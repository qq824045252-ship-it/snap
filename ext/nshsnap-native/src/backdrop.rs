//! The capture overlay's background, drawn by Direct2D from the frame in
//! [`crate::capture`]: one bitmap, no PNG, no base64, no image-cache entry.
//!
//! TSX renders it as
//! `nativeComponent("nshsnap/backdrop", { props: ["captureId"] })`.

use std::cell::RefCell;
use std::rc::Rc;

use nsh_platform_windows::{
    ComponentContext, Components, NativeComponent,
    windows::Win32::Graphics::{
        Direct2D::{
            D2D1_BITMAP_OPTIONS_NONE, D2D1_BITMAP_PROPERTIES1, D2D1_INTERPOLATION_MODE_LINEAR,
            ID2D1Bitmap1, ID2D1DeviceContext,
        },
        Direct2D::Common::{
            D2D_RECT_F, D2D_SIZE_U, D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_PIXEL_FORMAT,
        },
        Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM,
    },
};

/// The name TSX registers it by.
pub(crate) const NAME: &str = "nshsnap/backdrop";

struct Backdrop {
    context: ComponentContext,
    /// The capture the app asked for; 0 when the overlay is closed.
    capture_id: u64,
    /// The bitmap of that capture, made once and dropped when the id changes.
    bitmap: RefCell<Option<(u64, ID2D1Bitmap1)>>,
}

impl NativeComponent for Backdrop {
    fn draw(&self, dc: &ID2D1DeviceContext, size: (f32, f32)) {
        if self.capture_id == 0 {
            return;
        }
        let Some(frame) = crate::capture::load(self.capture_id) else {
            return;
        };
        let mut made = self.bitmap.borrow_mut();
        if made
            .as_ref()
            .is_none_or(|(id, _)| *id != frame.id)
        {
            let pixels = crate::capture::premultiplied_bgra(&frame);
            let properties = D2D1_BITMAP_PROPERTIES1 {
                pixelFormat: D2D1_PIXEL_FORMAT {
                    format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
                },
                dpiX: 96.0,
                dpiY: 96.0,
                bitmapOptions: D2D1_BITMAP_OPTIONS_NONE,
                colorContext: std::mem::ManuallyDrop::new(None),
            };
            let dimensions = D2D_SIZE_U {
                width: frame.width,
                height: frame.height,
            };
            // SAFETY: `pixels` holds `height` rows of `width * 4` bytes, which is
            // what the size and pitch promise.
            match unsafe {
                dc.CreateBitmap(
                    dimensions,
                    Some(pixels.as_ptr().cast()),
                    frame.width * 4,
                    &properties,
                )
            } {
                Ok(bitmap) => *made = Some((frame.id, bitmap)),
                Err(_) => *made = None,
            }
        }
        if let Some((_, bitmap)) = made.as_ref() {
            let bounds = D2D_RECT_F {
                left: 0.0,
                top: 0.0,
                right: size.0,
                bottom: size.1,
            };
            // SAFETY: a COM call on the live context with a bitmap of its device.
            unsafe {
                dc.DrawBitmap(
                    bitmap,
                    Some(&bounds),
                    1.0,
                    D2D1_INTERPOLATION_MODE_LINEAR,
                    None,
                    None,
                )
            };
        }
    }

    fn set_prop(&mut self, name: &str, value: Option<&serde_json::Value>) {
        if name != "captureId" {
            return;
        }
        let next = value.and_then(serde_json::Value::as_u64).unwrap_or(0);
        if next == self.capture_id {
            return;
        }
        self.capture_id = next;
        // A new capture (or none): the old bitmap goes with it.
        *self.bitmap.borrow_mut() = None;
        self.context.redraw();
    }
}

/// Registers [`Backdrop`] with the app's views.
pub(crate) fn register(components: &Components) {
    components.register(
        NAME,
        Rc::new(|context: ComponentContext| {
            let context_for_draw = context.clone();
            Box::new(Backdrop {
                context: context_for_draw,
                capture_id: 0,
                bitmap: RefCell::new(None),
            }) as Box<dyn NativeComponent>
        }),
    );
}
