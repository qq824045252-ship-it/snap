//! The capture overlay's background on Linux: a GTK picture showing the frame
//! in [`crate::capture`], the counterpart of the Windows Direct2D backdrop.
//!
//! TSX renders it as
//! `nativeComponent("nshsnap/backdrop", { props: ["captureId"] })`.

use std::cell::RefCell;
use std::rc::Rc;

use nsh_core::JsonValue;
use nsh_platform_linux::{gtk4 as gtk, ComponentContext, Components, NativeComponent};
use gtk::prelude::*;

/// The name TSX registers it by.
pub(crate) const NAME: &str = "nshsnap/backdrop";

struct Backdrop {
    picture: gtk::Picture,
    /// The capture the app asked for; 0 when the overlay is closed.
    capture_id: u64,
    /// The frame id currently painted, so the texture is made once per capture.
    shown: RefCell<Option<u64>>,
}

impl NativeComponent for Backdrop {
    fn widget(&self) -> gtk::Widget {
        self.picture.clone().upcast()
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        if name != "captureId" {
            return;
        }
        let next = value.and_then(JsonValue::as_u64).unwrap_or(0);
        if next == self.capture_id {
            return;
        }
        self.capture_id = next;
        *self.shown.borrow_mut() = None;
        self.refresh();
    }
}

impl Backdrop {
    fn refresh(&self) {
        if self.capture_id == 0 {
            self.picture.set_paintable(None::<&gtk::gdk::Texture>);
            return;
        }
        let Some(frame) = crate::capture::load(self.capture_id) else {
            return;
        };
        let mut shown = self.shown.borrow_mut();
        if *shown == Some(frame.id) {
            return;
        }
        let (width, height) = frame.rgba.dimensions();
        let bytes = gtk::glib::Bytes::from_owned(frame.rgba.as_raw().clone());
        let texture = gtk::gdk::MemoryTexture::new(
            width as i32,
            height as i32,
            gtk::gdk::MemoryFormat::R8g8b8a8,
            &bytes,
            width as usize * 4,
        );
        self.picture.set_paintable(Some(&texture));
        *shown = Some(frame.id);
    }
}

/// Registers [`Backdrop`] with the app's views.
pub(crate) fn register(components: &Components) {
    components.register(
        NAME,
        Rc::new(|_context: ComponentContext| {
            let picture = gtk::Picture::new();
            picture.set_content_fit(gtk::ContentFit::Fill);
            picture.set_can_shrink(true);
            Box::new(Backdrop {
                picture,
                capture_id: 0,
                shown: RefCell::new(None),
            }) as Box<dyn NativeComponent>
        }),
    );
}
