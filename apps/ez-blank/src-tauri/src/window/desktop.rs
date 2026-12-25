use super::{read, write, Closing, LABEL};
use serde::{Deserialize, Serialize};
use std::{sync::atomic::Ordering, time::Duration};
use tauri::{
    utils::config::Color, webview::NewWindowResponse, App, AppHandle, LogicalPosition, LogicalSize,
    Manager, Theme, Url, WebviewWindowBuilder, Window, WindowEvent, Wry,
};

type Builder<'a> = WebviewWindowBuilder<'a, Wry, App>;

/// What wry gives WebView2 when it is given nothing else.
const WEB_VIEW_ARGUMENTS: &str = "--autoplay-policy=no-user-gesture-required --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

/// How long the page gets to save what is still on its way when the window closes.
const CLOSING_TIME: Duration = Duration::from_secs(3);

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    maximized: bool,
}

/// `--color-bg` of each theme (packages/design/colors.css).
pub fn background(theme: Theme) -> Color {
    match theme {
        Theme::Dark => Color(0x12, 0x13, 0x14, 255),
        _ => Color(255, 255, 255, 255),
    }
}

pub fn place<'a>(app: &'a App, window: Builder<'a>, theme: Theme) -> Builder<'a> {
    let mut window = window
        .title("Blank")
        .inner_size(1000.0, 720.0)
        .min_inner_size(320.0, 320.0)
        .theme(Some(theme))
        .background_color(background(theme))
        .on_new_window(|url, _| {
            open_outside(url);
            NewWindowResponse::Deny
        });
    if let Some(directory) = app.state::<crate::DataDirectory>().web_view() {
        window = window.data_directory(directory);
        // WebView2 reads this itself, but not in an app run as an administrator, as CI does.
        if let Ok(arguments) = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") {
            window = window.additional_browser_args(&format!("{WEB_VIEW_ARGUMENTS} {arguments}"));
        }
    }
    match read::<Bounds>(app.handle(), "window").filter(|bounds| is_on_a_screen(app, bounds)) {
        Some(bounds) => window
            .inner_size(bounds.width, bounds.height)
            .position(bounds.x, bounds.y)
            .maximized(bounds.maximized),
        None => window.center(),
    }
}

/// A link in a page opens in the person's own browser, or their mail app.
fn open_outside(url: Url) {
    if matches!(url.scheme(), "https" | "http" | "mailto") {
        // Off the window's thread, which waits for this answer.
        std::thread::spawn(move || open::that_detached(url.as_str()));
    }
}

/// A screen can be gone since the window was last on it.
fn is_on_a_screen(app: &App, bounds: &Bounds) -> bool {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .any(|monitor| {
            let scale = monitor.scale_factor();
            let at: LogicalPosition<f64> = monitor.position().to_logical(scale);
            let size: LogicalSize<f64> = monitor.size().to_logical(scale);
            title_bar_shows(bounds, at, size)
        })
}

/// Enough of the title bar to take hold of is inside the screen.
fn title_bar_shows(bounds: &Bounds, at: LogicalPosition<f64>, size: LogicalSize<f64>) -> bool {
    const GRIP: f64 = 80.0;
    bounds.x + bounds.width >= at.x + GRIP
        && bounds.x + GRIP <= at.x + size.width
        && bounds.y >= at.y - 10.0
        && bounds.y + GRIP <= at.y + size.height
}

fn remember_bounds(window: &Window) -> tauri::Result<()> {
    if window.is_minimized()? {
        return Ok(());
    }
    let app = window.app_handle();
    let maximized = window.is_maximized()?;
    let scale = window.scale_factor()?;
    let at = window.outer_position()?.to_logical(scale);
    let size = window.inner_size()?.to_logical(scale);
    let current = Bounds {
        x: at.x,
        y: at.y,
        width: size.width,
        height: size.height,
        maximized,
    };
    // A maximized window keeps the size it goes back to.
    let bounds = match read::<Bounds>(app, "window") {
        Some(normal) if maximized => Bounds {
            maximized,
            ..normal
        },
        None if maximized => return Ok(()),
        _ => current,
    };
    write(app, "window", &bounds);
    Ok(())
}

/// Closing hides the window at once and lets the page finish saving out of sight.
pub fn on_event(window: &Window, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    if window.state::<Closing>().0.swap(true, Ordering::SeqCst) {
        return;
    }
    api.prevent_close();
    let _ = remember_bounds(window);
    let _ = window.hide();
    if let Some(page) = window.get_webview_window(LABEL) {
        let _ = page.eval("window.dispatchEvent(new Event('blank:close'))");
    }
    let window = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(CLOSING_TIME);
        let _ = window.destroy();
    });
}

/// Blank is opened again while it is running: its window comes forward.
pub fn come_forward(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_left_on_a_screen_that_is_gone_is_not_opened_there() {
        let at = LogicalPosition::new(0.0, 0.0);
        let size = LogicalSize::new(1920.0, 1080.0);
        let window = |x: f64, y: f64| Bounds {
            x,
            y,
            width: 1000.0,
            height: 720.0,
            maximized: false,
        };
        for (x, y, shows) in [
            (100.0, 100.0, true),
            (-900.0, 100.0, true),
            (-950.0, 100.0, false),
            (1900.0, 100.0, false),
            (2000.0, 100.0, false),
            (100.0, 1060.0, false),
            (100.0, -700.0, false),
        ] {
            assert_eq!(title_bar_shows(&window(x, y), at, size), shows, "{x}, {y}");
        }
    }
}
