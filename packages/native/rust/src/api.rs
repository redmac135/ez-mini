//! Requests to the ez mini API. The API signs a device in with cookies. A web view treats them as
//! another site's, so the app keeps them itself: out of the page's reach, and in the system's
//! password store between launches. Requests go to the API and nowhere else.

use crate::{bytes, vault::Vault, wire};
use reqwest::{
    header::{COOKIE, SET_COOKIE},
    redirect, Client, Method,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::{Mutex, MutexGuard},
    time::Duration,
};
use tauri::{
    ipc::{Request, Response},
    State,
};

/// One request to the API (packages/native/src/fetch.ts).
#[tauri::command]
pub async fn api(request: Request<'_>, api: State<'_, Api>) -> Result<Response, String> {
    let message = bytes(&request)?;
    let (call, blobs) = wire::decode(&message)?;
    let body = blobs.first().map(|body| body.to_vec());
    let (head, body) = api.send(call, body).await?;
    Ok(Response::new(wire::encode(&head, &[body])?))
}

const API_URL: &str = "https://mini.api.ethanzhao.ca/v1";

type Cookies = BTreeMap<String, String>;

#[derive(Deserialize)]
pub struct Call {
    method: String,
    /// The part after `/v1`.
    path: String,
    #[serde(default)]
    headers: BTreeMap<String, String>,
}

pub struct Api {
    client: Client,
    base: String,
    vault: Vault,
    /// Read from the vault at the first request, so starting the app never waits for it.
    cookies: Mutex<Option<Cookies>>,
}

impl Api {
    /// `base` is another API to use, for tests. `agent` is how the app names itself: `Blank/1.2.3`.
    pub fn new(vault: Vault, base: Option<String>, agent: &str) -> Self {
        Self {
            client: Client::builder()
                .user_agent(agent)
                .redirect(redirect::Policy::none())
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(60))
                .build()
                .expect("the HTTP client starts"),
            base: base.unwrap_or_else(|| API_URL.into()),
            vault,
            cookies: Mutex::new(None),
        }
    }

    pub async fn send(
        &self,
        call: Call,
        body: Option<Vec<u8>>,
    ) -> Result<(Value, Vec<u8>), String> {
        if !call.path.starts_with('/') {
            return Err("Not an API path.".into());
        }
        let method =
            Method::from_bytes(call.method.as_bytes()).map_err(|error| error.to_string())?;
        let mut request = self
            .client
            .request(method, format!("{}{}", self.base, call.path));
        for (name, value) in call.headers {
            request = request.header(name, value);
        }
        if let Some(cookies) = cookie_header(self.cookies().get_or_insert_default()) {
            request = request.header(COOKIE, cookies);
        }
        if let Some(body) = body {
            request = request.body(body);
        }
        let again = request.try_clone();
        let mut response = request.send().await;
        // A connection kept from before can be dead without notice: iOS ends them all while the app
        // sleeps. As a browser does, ask once more on a new one.
        if let (Err(error), Some(again)) = (&response, again) {
            if error.is_request() && !error.is_connect() && !error.is_timeout() {
                response = again.send().await;
            }
        }
        let response = response.map_err(|error| error.without_url().to_string())?;
        self.keep_cookies(
            response
                .headers()
                .get_all(SET_COOKIE)
                .iter()
                .filter_map(|value| value.to_str().ok()),
        );
        let headers: BTreeMap<&str, &str> = response
            .headers()
            .iter()
            .filter(|(name, _)| *name != SET_COOKIE)
            .filter_map(|(name, value)| Some((name.as_str(), value.to_str().ok()?)))
            .collect();
        let head = json!({ "status": response.status().as_u16(), "headers": headers });
        let body = response
            .bytes()
            .await
            .map_err(|error| error.without_url().to_string())?;
        Ok((head, body.into()))
    }

    fn cookies(&self) -> MutexGuard<'_, Option<Cookies>> {
        let mut cookies = self
            .cookies
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if cookies.is_none() {
            let saved = self
                .vault
                .read()
                .and_then(|text| serde_json::from_str(&text).ok());
            *cookies = Some(saved.unwrap_or_default());
        }
        cookies
    }

    fn keep_cookies<'a>(&self, set: impl Iterator<Item = &'a str>) {
        let mut guard = self.cookies();
        let cookies = guard.get_or_insert_default();
        let before = cookies.clone();
        for cookie in set {
            set_cookie(cookies, cookie);
        }
        if *cookies != before {
            if let Ok(text) = serde_json::to_string(cookies) {
                self.vault.write(&text);
            }
        }
    }
}

fn cookie_header(cookies: &Cookies) -> Option<String> {
    let pairs: Vec<String> = cookies
        .iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect();
    (!pairs.is_empty()).then(|| pairs.join("; "))
}

/// The API only ever sets a cookie for itself, for 90 days, or clears one.
fn set_cookie(cookies: &mut Cookies, header: &str) {
    let mut parts = header.split(';').map(str::trim);
    let Some((name, value)) = parts.next().and_then(|pair| pair.split_once('=')) else {
        return;
    };
    let cleared = parts.any(|part| part.eq_ignore_ascii_case("max-age=0"));
    if cleared || value.is_empty() {
        cookies.remove(name);
    } else {
        cookies.insert(name.into(), value.into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::{TcpListener, TcpStream},
    };

    fn read_request(stream: &mut TcpStream) {
        let mut request = Vec::new();
        let mut part = [0; 1024];
        while !request.ends_with(b"\r\n\r\n") {
            let length = stream.read(&mut part).unwrap();
            assert_ne!(length, 0, "the connection closed before a request");
            request.extend_from_slice(&part[..length]);
        }
    }

    #[test]
    fn a_connection_that_died_unnoticed_is_replaced() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let answer = b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok";
        let server = std::thread::spawn(move || {
            let (mut first, _) = listener.accept().unwrap();
            read_request(&mut first);
            first.write_all(answer).unwrap();
            // The next request comes on the same connection and gets no answer.
            read_request(&mut first);
            drop(first);
            let (mut second, _) = listener.accept().unwrap();
            read_request(&mut second);
            second.write_all(answer).unwrap();
        });
        let nowhere = std::env::temp_dir().join("ez-no-sign-in");
        let api = Api::new(Vault::in_directory(&nowhere), Some(base), "test");
        let call = || Call {
            method: "GET".into(),
            path: "/pages".into(),
            headers: BTreeMap::new(),
        };
        tauri::async_runtime::block_on(async {
            for _ in 0..2 {
                assert_eq!(api.send(call(), None).await.unwrap().1, b"ok");
            }
        });
        server.join().unwrap();
    }

    #[test]
    fn cookies_are_kept_replaced_and_cleared() {
        let mut cookies = Cookies::new();
        assert_eq!(cookie_header(&cookies), None);
        set_cookie(
            &mut cookies,
            "device=a%3D1; Path=/; HttpOnly; Max-Age=7776000",
        );
        set_cookie(&mut cookies, "session=one; Path=/");
        set_cookie(&mut cookies, "session=two; Path=/");
        assert_eq!(
            cookie_header(&cookies).unwrap(),
            "device=a%3D1; session=two"
        );
        set_cookie(&mut cookies, "session=; Path=/; Max-Age=0; Secure");
        set_cookie(&mut cookies, "nonsense");
        assert_eq!(cookie_header(&cookies).unwrap(), "device=a%3D1");
    }
}
