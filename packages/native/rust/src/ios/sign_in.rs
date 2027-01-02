//! Signing in with a provider on an iPhone or iPad: the system shows the provider's page in a
//! browser sheet over the app, with the person's own Safari sign-ins, and hands the app the address
//! it ends at (RFC 8252). The page finishes the sign-in (packages/native/src/oauth.ts); no password or
//! session comes by here.

use block2::RcBlock;
use objc2::{
    define_class, msg_send, rc::Retained, runtime::ProtocolObject, AnyThread, DefinedClass,
    MainThreadMarker, MainThreadOnly,
};
use objc2_authentication_services::{
    ASWebAuthenticationPresentationContextProviding, ASWebAuthenticationSession,
    ASWebAuthenticationSessionCallback,
};
use objc2_foundation::{NSError, NSObject, NSObjectProtocol, NSString, NSURL};
use objc2_ui_kit::{UIView, UIWindow};
use std::cell::RefCell;
use tauri::{async_runtime::channel, AppHandle, Manager, Url, WebviewWindow};

/// The answer of someone who closes the sheet, as the API words it.
const CANCELLED: &str = "?oauth=error&oauth_reason=cancelled";

thread_local! {
    /// The open sheet, which closes when this is dropped. Only the main thread has one.
    static OPEN: RefCell<Option<(Retained<ASWebAuthenticationSession>, Retained<Anchor>)>> =
        const { RefCell::new(None) };
}

define_class!(
    // SAFETY: NSObject has no rules for subclasses, and Anchor has no Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Retained<UIWindow>]
    struct Anchor;

    unsafe impl NSObjectProtocol for Anchor {}

    unsafe impl ASWebAuthenticationPresentationContextProviding for Anchor {
        #[unsafe(method_id(presentationAnchorForWebAuthenticationSession:))]
        fn window_of(&self, _session: &ASWebAuthenticationSession) -> Retained<UIWindow> {
            self.ivars().clone()
        }
    }
);

impl Anchor {
    fn new(window: Retained<UIWindow>, on_main: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(on_main).set_ivars(window);
        // SAFETY: NSObject's init.
        unsafe { msg_send![super(this), init] }
    }
}

/// The address the sheet has to come back to. Its scheme is the app's identifier: only this app is
/// handed an address with it while the sheet is open, so nothing registers it.
#[tauri::command]
pub fn sign_in_listen(key: String, app: AppHandle) -> Result<String, String> {
    if key.len() < 32
        || !key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err("Not a key.".into());
    }
    Ok(format!("{}:/{key}", app.config().identifier))
}

/// Shows the provider's page and waits for its answer, `?` included.
#[tauri::command]
pub async fn sign_in_open(address: Url, window: WebviewWindow) -> Result<String, String> {
    if !matches!(address.scheme(), "https" | "http") {
        return Err("Not a web page.".into());
    }
    let scheme = window.config().identifier.clone();
    let (answers, mut answer) = channel::<String>(1);
    window
        .with_webview(move |page| {
            // SAFETY: the web view is a UIView, alive and on this thread for as long as this runs.
            let view: &UIView = unsafe { &*page.inner().cast() };
            let (Some(on_main), Some(window)) = (MainThreadMarker::new(), view.window()) else {
                return;
            };
            let done = RcBlock::new(move |url: *mut NSURL, _error: *mut NSError| {
                // SAFETY: the system passes an address, or null and an error.
                let query = unsafe { url.as_ref() }
                    .and_then(|url| url.query())
                    .map(|query| format!("?{query}"));
                let _ = answers.try_send(query.unwrap_or_else(|| CANCELLED.into()));
            });
            let Some(address) = NSURL::URLWithString(&NSString::from_str(address.as_str())) else {
                return;
            };
            close(OPEN.take());
            let anchor = Anchor::new(window, on_main);
            // SAFETY: the block lives until the session has called it, and the anchor as long as
            // the session, in OPEN.
            unsafe {
                let session = ASWebAuthenticationSession::initWithURL_callback_completionHandler(
                    ASWebAuthenticationSession::alloc(),
                    &address,
                    &ASWebAuthenticationSessionCallback::callbackWithCustomScheme(
                        &NSString::from_str(&scheme),
                    ),
                    RcBlock::as_ptr(&done),
                );
                session.setPresentationContextProvider(Some(ProtocolObject::from_ref(&*anchor)));
                session.start();
                OPEN.set(Some((session, anchor)));
            }
        })
        .map_err(|error| error.to_string())?;
    let answer = answer.recv().await.ok_or("The sign-in did not open.")?;
    let _ = window.run_on_main_thread(|| drop(OPEN.take()));
    Ok(answer)
}

#[tauri::command]
pub fn sign_in_stop(app: AppHandle) {
    let _ = app.run_on_main_thread(|| close(OPEN.take()));
}

fn close(open: Option<(Retained<ASWebAuthenticationSession>, Retained<Anchor>)>) {
    if let Some((session, _)) = open {
        // SAFETY: cancelling one that has ended does nothing.
        unsafe { session.cancel() };
    }
}
