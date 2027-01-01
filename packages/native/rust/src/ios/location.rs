//! Where this iPhone is. The page's own `navigator.geolocation` works too, but then iOS asks twice,
//! once for the app and once for the "website" in it, and the second time at every start.

use objc2::{
    define_class, msg_send, rc::Retained, runtime::ProtocolObject, DefinedClass, MainThreadMarker,
    MainThreadOnly,
};
use objc2_core_location::{
    CLAuthorizationStatus, CLLocation, CLLocationManager, CLLocationManagerDelegate,
};
use objc2_foundation::{NSArray, NSError, NSObject, NSObjectProtocol};
use serde::Serialize;
use std::cell::RefCell;
use tauri::{
    async_runtime::{channel, Sender},
    AppHandle,
};

#[derive(Serialize)]
pub struct Position {
    lat: f64,
    lng: f64,
}

/// None when the person said no.
type Answer = Result<Option<Position>, String>;

/// How old a position the system still has may be, in seconds. The page asks the same of a browser.
const FRESH: f64 = 600.0;

/// Enough to name the city and what is close by, and there sooner than a street address. Apple's name
/// for it, kCLLocationAccuracyHundredMeters, would make every app link its framework.
const METERS: f64 = 100.0;

thread_local! {
    /// The question under way, which ends when this is dropped. Only the main thread has one.
    static ASKING: RefCell<Option<(Retained<CLLocationManager>, Retained<Listener>)>> =
        const { RefCell::new(None) };
}

define_class!(
    // SAFETY: NSObject has no rules for subclasses, and Listener has no Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Sender<Answer>]
    struct Listener;

    unsafe impl NSObjectProtocol for Listener {}

    unsafe impl CLLocationManagerDelegate for Listener {
        /// Called once at the start, and again when the person has answered.
        #[unsafe(method(locationManagerDidChangeAuthorization:))]
        fn authorization(&self, manager: &CLLocationManager) {
            // SAFETY: plain calls on a manager that is alive.
            unsafe {
                match manager.authorizationStatus() {
                    CLAuthorizationStatus::NotDetermined => manager.requestWhenInUseAuthorization(),
                    CLAuthorizationStatus::Denied | CLAuthorizationStatus::Restricted => {
                        self.answer(Ok(None))
                    }
                    _ => match manager.location().filter(|place| age(place) < FRESH) {
                        Some(place) => self.answer(Ok(Some(position(&place)))),
                        None => manager.requestLocation(),
                    },
                }
            }
        }

        #[unsafe(method(locationManager:didUpdateLocations:))]
        fn found(&self, _manager: &CLLocationManager, places: &NSArray<CLLocation>) {
            if let Some(place) = places.lastObject() {
                self.answer(Ok(Some(position(&place))));
            }
        }

        #[unsafe(method(locationManager:didFailWithError:))]
        fn failed(&self, _manager: &CLLocationManager, error: &NSError) {
            self.answer(Err(error.localizedDescription().to_string()));
        }
    }
);

impl Listener {
    fn new(answers: Sender<Answer>, on_main: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(on_main).set_ivars(answers);
        // SAFETY: NSObject's init.
        unsafe { msg_send![super(this), init] }
    }

    /// The first answer counts, and the channel holds one.
    fn answer(&self, answer: Answer) {
        let _ = self.ivars().try_send(answer);
    }
}

fn position(place: &CLLocation) -> Position {
    // SAFETY: reads what the location holds.
    let at = unsafe { place.coordinate() };
    Position {
        lat: at.latitude,
        lng: at.longitude,
    }
}

fn age(place: &CLLocation) -> f64 {
    // SAFETY: reads what the location holds.
    -unsafe { place.timestamp() }.timeIntervalSinceNow()
}

/// Where the phone is, asking the person the first time.
#[tauri::command]
pub async fn locate(app: AppHandle) -> Answer {
    let (answers, mut answer) = channel::<Answer>(1);
    app.run_on_main_thread(move || {
        let Some(on_main) = MainThreadMarker::new() else {
            return;
        };
        let listener = Listener::new(answers, on_main);
        // SAFETY: made on the main thread, which then calls the listener. ASKING keeps both.
        let manager = unsafe {
            let manager = CLLocationManager::new();
            manager.setDesiredAccuracy(METERS);
            manager.setDelegate(Some(ProtocolObject::from_ref(&*listener)));
            manager
        };
        ASKING.set(Some((manager, listener)));
    })
    .map_err(|error| error.to_string())?;
    let answer = answer.recv().await.unwrap_or(Err("No answer.".into()));
    let _ = app.run_on_main_thread(|| drop(ASKING.take()));
    answer
}
