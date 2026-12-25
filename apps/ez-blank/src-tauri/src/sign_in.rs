//! Signing in with a provider, in the person's own browser. The provider's answer comes back as a
//! request to this computer, on a port that is open only while the app waits for it (RFC 8252).
//! The page finishes the sign-in (src/lib/native/oauth.ts); no password or session comes by here.

use crate::window::come_forward;
use std::{net::TcpListener, sync::Mutex, time::Duration};
use tauri::{AppHandle, State, Url};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    sync::{mpsc, oneshot},
    time::{sleep, timeout},
};

/// How long the API keeps a sign-in open.
const TIME_TO_SIGN_IN: Duration = Duration::from_secs(10 * 60);
const TIME_TO_ASK: Duration = Duration::from_secs(10);
const LONGEST_REQUEST: usize = 16 * 1024;

#[derive(Default)]
pub struct SignIn(Mutex<Current>);

#[derive(Default)]
struct Current {
    listener: Option<(TcpListener, String)>,
    /// Dropped to end the wait that holds the other half.
    waiting: Option<oneshot::Sender<()>>,
}

impl SignIn {
    fn replace(&self, listener: Option<(TcpListener, String)>) {
        let mut current = self.0.lock().unwrap_or_else(|error| error.into_inner());
        *current = Current {
            listener,
            waiting: None,
        };
    }
}

/// Starts listening, and returns the address the browser has to come back to.
#[tauri::command]
pub fn sign_in_listen(key: String, state: State<'_, SignIn>) -> Result<String, String> {
    if key.len() < 32
        || !key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err("Not a key.".into());
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|error| error.to_string())?;
    listener
        .set_nonblocking(true)
        .map_err(|error| error.to_string())?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let address = format!("http://127.0.0.1:{port}/{key}");
    state.replace(Some((listener, key)));
    Ok(address)
}

/// Opens the provider's page in the browser and waits for its answer, `?` included.
#[tauri::command]
pub async fn sign_in_open(
    address: Url,
    app: AppHandle,
    state: State<'_, SignIn>,
) -> Result<String, String> {
    if !is_a_page(&address) {
        return Err("Not a web page.".into());
    }
    let (waiting, stopped) = oneshot::channel();
    let (listener, key) = {
        let mut current = state.0.lock().unwrap_or_else(|error| error.into_inner());
        current.waiting = Some(waiting);
        current.listener.take().ok_or("Nothing listens.")?
    };
    let listener =
        tokio::net::TcpListener::from_std(listener).map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || open::that_detached(address.as_str()))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    let answer = tokio::select! {
        answer = answer_to(listener, key) => answer,
        _ = stopped => return Err("Stopped.".into()),
        _ = sleep(TIME_TO_SIGN_IN) => return Err("The sign-in took too long.".into()),
    };
    come_forward(&app);
    Ok(answer)
}

#[tauri::command]
pub fn sign_in_stop(state: State<'_, SignIn>) {
    state.replace(None);
}

/// Tests have their provider on this computer.
fn is_a_page(address: &Url) -> bool {
    match address.scheme() {
        "https" => true,
        "http" => address.host_str() == Some("127.0.0.1"),
        _ => false,
    }
}

/// The query of the first request for `/key`. A browser also opens connections it says nothing
/// on, so each has its own task.
async fn answer_to(listener: tokio::net::TcpListener, key: String) -> String {
    let (answers, mut answer) = mpsc::channel(1);
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                if let Ok((stream, _)) = accepted {
                    let (answers, key) = (answers.clone(), key.clone());
                    tauri::async_runtime::spawn(async move {
                        if let Ok(Some(query)) = timeout(TIME_TO_ASK, serve(stream, &key)).await {
                            let _ = answers.send(query).await;
                        }
                    });
                }
            }
            Some(query) = answer.recv() => return query,
        }
    }
}

async fn serve(mut stream: TcpStream, key: &str) -> Option<String> {
    let mut request = Vec::new();
    while !request.windows(4).any(|end| end == b"\r\n\r\n") {
        if request.len() > LONGEST_REQUEST || stream.read_buf(&mut request).await.ok()? == 0 {
            return None;
        }
    }
    let query = query_of(&request, key);
    let (status, page) = match &query {
        Some(query) => ("200 OK", page_for(query)),
        None => ("404 Not Found", String::new()),
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{page}",
        page.len()
    );
    // The answer counts even when the browser is gone before it has the page.
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
    query
}

/// The `?` part of a `GET` for `/key`, when it has one.
fn query_of(request: &[u8], key: &str) -> Option<String> {
    let line = request.split(|byte| *byte == b'\r').next()?;
    let target = std::str::from_utf8(line)
        .ok()?
        .strip_prefix("GET /")?
        .split(' ')
        .next()?;
    let query = target.strip_prefix(key)?;
    (query.len() > 1 && query.starts_with('?')).then(|| query.to_string())
}

fn page_for(query: &str) -> String {
    let failed = query[1..]
        .split('&')
        .any(|part| part.starts_with("error=") || part == "oauth=error");
    include_str!("sign_in.html").replace(
        "MESSAGE",
        if failed {
            "Sign-in didn’t finish. Go back to Blank to try again."
        } else {
            "You can close this tab and go back to Blank."
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_request_for_the_key_is_an_answer() {
        let query = |line: &str| query_of(format!("{line}\r\nHost: x\r\n\r\n").as_bytes(), "key");
        assert_eq!(
            query("GET /key?flow=1&code=2 HTTP/1.1").as_deref(),
            Some("?flow=1&code=2")
        );
        for other in [
            "GET /favicon.ico HTTP/1.1",
            "GET /key HTTP/1.1",
            "GET /key? HTTP/1.1",
            "GET /keys?code=2 HTTP/1.1",
            "GET /?code=2 HTTP/1.1",
            "POST /key?code=2 HTTP/1.1",
        ] {
            assert_eq!(query(other), None, "{other}");
        }
    }

    #[test]
    fn only_a_web_page_is_opened() {
        for (address, is) in [
            ("https://github.com/login", true),
            ("http://127.0.0.1:1234/", true),
            ("http://example.com/", false),
            ("file:///C:/Windows/System32/calc.exe", false),
            ("ms-settings:", false),
        ] {
            assert_eq!(is_a_page(&address.parse().unwrap()), is, "{address}");
        }
    }

    #[test]
    fn a_silent_connection_and_a_wrong_address_do_not_end_the_wait() {
        tauri::async_runtime::block_on(async {
            let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
                .await
                .unwrap();
            let port = listener.local_addr().unwrap().port();
            let waiting = tauri::async_runtime::spawn(answer_to(listener, "key".into()));
            let _silent = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let get = |path: &'static str| async move {
                let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
                let request = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
                stream.write_all(request.as_bytes()).await.unwrap();
                let mut response = String::new();
                stream.read_to_string(&mut response).await.unwrap();
                response
            };
            assert!(get("/other?code=1").await.starts_with("HTTP/1.1 404"));
            assert!(get("/key?flow=1&code=2").await.contains("close this tab"));
            assert_eq!(waiting.await.unwrap(), "?flow=1&code=2");
        });
    }
}
