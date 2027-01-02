//! The app's one window. What it does differently from a browser on an iPhone or iPad: no bar above the keyboard, links
//! open in Safari, and a file the page makes goes to the system's share sheet.

use block2::RcBlock;
use objc2::{msg_send, rc::Retained, runtime::Bool, MainThreadMarker, MainThreadOnly};
use objc2_foundation::{NSArray, NSDictionary, NSString, NSURL};
use objc2_ui_kit::{
    UIActivityViewController, UIApplication, UIColor, UIDevice, UIModalPresentationStyle,
    UIScrollView, UIScrollViewKeyboardDismissMode, UIUserInterfaceIdiom, UIUserInterfaceStyle,
    UIView, UIViewController,
};
use std::{path::PathBuf, sync::Mutex};
use tauri::{
    webview::DownloadEvent, App, Theme, Url, Webview, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Wry,
};

use crate::background;

type Builder<'a> = WebviewWindowBuilder<'a, Wry, App>;

/// Opens it in the colour of the theme it was left in, so nothing flashes while the page loads.
/// Without one, it looks as the phone does until the page says.
pub fn open(app: &App, theme: Option<Theme>) -> tauri::Result<()> {
    let window =
        WebviewWindowBuilder::new(app, "main", WebviewUrl::default()).use_https_scheme(true);
    let window = match theme {
        Some(theme) => place(window).background_color(background(theme)),
        None => place(window),
    };
    let window = window.build()?;
    settle(&window)?;
    match theme {
        Some(theme) => dress(&window, theme),
        None => Ok(()),
    }
}

fn place(window: Builder<'_>) -> Builder<'_> {
    let saved = Mutex::new(None::<PathBuf>);
    window
        // The arrows and the check mark are of no use in an editor, and take a row of its space.
        .with_input_accessory_view_builder(|_| None)
        .on_navigation(|url| {
            let outside = matches!(url.scheme(), "https" | "http" | "mailto" | "sms" | "tel")
                && !tauri::is_dev();
            if outside {
                open_outside(url);
            }
            !outside
        })
        .on_download(move |page, event| {
            let mut saved = saved.lock().unwrap_or_else(|error| error.into_inner());
            match event {
                DownloadEvent::Requested { destination, .. } => {
                    let name = destination.file_name().unwrap_or_default();
                    let file = std::env::temp_dir().join(name);
                    // WebKit refuses to write over what an earlier export left.
                    let _ = std::fs::remove_file(&file);
                    *destination = file.clone();
                    *saved = Some(file);
                }
                DownloadEvent::Finished { success: true, .. } => {
                    if let Some(file) = saved.take() {
                        share(&page, file);
                    }
                }
                _ => {}
            }
            true
        })
}

/// What the web view has no setting for until it exists.
fn settle(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|page| {
        // SAFETY: the web view is a UIView, alive and on this thread for as long as this runs.
        unsafe {
            let view: &UIView = &*page.inner().cast();
            let scroll: Retained<UIScrollView> = msg_send![view, scrollView];
            // With no check mark to tap, pulling the page down over the keyboard puts it away.
            scroll.setKeyboardDismissMode(UIScrollViewKeyboardDismissMode::Interactive);
            // A swipe from the edge goes back through the pages opened, as in Safari.
            let _: () = msg_send![view, setAllowsBackForwardNavigationGestures: true];
        }
    })
}

/// The theme is the page's own and not the phone's, so the clock, the keyboard and what shows past
/// the page's ends have to be told.
pub fn dress(window: &WebviewWindow, theme: Theme) -> tauri::Result<()> {
    let tauri::window::Color(red, green, blue, _) = background(theme);
    let style = match theme {
        Theme::Dark => UIUserInterfaceStyle::Dark,
        _ => UIUserInterfaceStyle::Light,
    };
    window.with_webview(move |page| {
        let part = |value: u8| f64::from(value) / 255.0;
        // SAFETY: the web view is a UIView, alive and on this thread for as long as this runs.
        unsafe {
            let view: &UIView = &*page.inner().cast();
            view.setBackgroundColor(Some(&UIColor::colorWithRed_green_blue_alpha(
                part(red),
                part(green),
                part(blue),
                1.0,
            )));
            if let Some(window) = view.window() {
                window.setOverrideUserInterfaceStyle(style);
            }
        }
    })
}

/// A link in a page opens in Safari, or in the app it belongs to.
fn open_outside(url: &Url) {
    let Some(on_main) = MainThreadMarker::new() else {
        return;
    };
    if let Some(url) = NSURL::URLWithString(&NSString::from_str(url.as_str())) {
        // SAFETY: no options, so none of the wrong type.
        unsafe {
            UIApplication::sharedApplication(on_main).openURL_options_completionHandler(
                &url,
                &NSDictionary::new(),
                None,
            );
        }
    }
}

/// Where the file goes is the person's choice: Files, Mail, AirDrop or another app.
fn share(page: &Webview, file: PathBuf) {
    let _ = page.with_webview(move |page| {
        let Some(on_main) = MainThreadMarker::new() else {
            return;
        };
        let file = NSURL::fileURLWithPath(&NSString::from_str(&file.to_string_lossy()));
        // SAFETY: the web view is a UIView, alive and on this thread for as long as this runs, and
        // a file's address is something the sheet can share.
        unsafe {
            let view: &UIView = &*page.inner().cast();
            let Some(below) = view.window().and_then(|window| window.rootViewController()) else {
                return;
            };
            let sheet = UIActivityViewController::initWithActivityItems_applicationActivities(
                UIActivityViewController::alloc(on_main),
                &NSArray::from_slice(&[file.as_ref()]),
                None,
            );
            // Straight from the window, iOS 26 squeezes the sheet into a corner. From an empty screen
            // over the page it opens whole, and that screen goes again with the sheet.
            let over = UIViewController::new(on_main);
            over.setModalPresentationStyle(UIModalPresentationStyle::OverFullScreen);
            // An iPad shows it as a popover, which has to come from somewhere.
            if UIDevice::currentDevice(on_main).userInterfaceIdiom() == UIUserInterfaceIdiom::Pad {
                if let Some(popover) = sheet.popoverPresentationController() {
                    popover.setSourceView(over.view().as_deref());
                }
            }
            let page = below.clone();
            let closed = RcBlock::new(move |_, _: Bool, _, _| {
                page.dismissViewControllerAnimated_completion(false, None);
            });
            sheet.setCompletionWithItemsHandler(RcBlock::as_ptr(&closed));
            below.presentViewController_animated_completion(&over, false, None);
            over.presentViewController_animated_completion(&sheet, true, None);
        }
    });
}
