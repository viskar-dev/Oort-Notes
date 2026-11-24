//! Decode untrusted raster images with allocation/dimension limits and persist
//! only small, re-encoded PNGs. The first frame of animated images is sufficient.

use std::io::Cursor;

use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageFormat, ImageReader, Limits};

pub(super) fn encode_preview(bytes: &[u8], size: u32) -> Option<String> {
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    if !matches!(
        reader.format(),
        Some(
            ImageFormat::Png
                | ImageFormat::Jpeg
                | ImageFormat::Gif
                | ImageFormat::WebP
                | ImageFormat::Ico
        )
    ) {
        return None;
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    // Normal Open Graph artwork can be a 4K RGBA PNG (Instagram's is
    // 4168×4168, about 67 MiB decoded). Keep a finite budget without
    // rejecting those legitimate previews before they can be resized.
    limits.max_alloc = Some(96 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode().ok()?;
    let mut thumbnail = image.thumbnail(size, size);
    // Dense photographs may exceed the storage cap even at 600px. Reduce
    // dimensions rather than discarding an otherwise valid preview image.
    for _ in 0..3 {
        let mut output = Cursor::new(Vec::new());
        thumbnail.write_to(&mut output, ImageFormat::Png).ok()?;
        let bytes = output.into_inner();
        if bytes.len() <= 512 * 1024 {
            return Some(format!("data:image/png;base64,{}", STANDARD.encode(bytes)));
        }
        thumbnail =
            thumbnail.thumbnail(thumbnail.width().max(2) / 2, thumbnail.height().max(2) / 2);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_active_mislabeled_and_truncated_images() {
        for bytes in [
            b"<svg xmlns='http://www.w3.org/2000/svg'/>".as_slice(),
            b"<html>not an image</html>",
            b"",
            b"\x89PNG\r\n\x1a\nrest",
        ] {
            assert!(encode_preview(bytes, 600).is_none());
        }
    }

    #[test]
    fn resizes_and_reencodes_to_portable_png() {
        let image = image::DynamicImage::new_rgb8(1200, 630);
        let mut original = Cursor::new(Vec::new());
        image.write_to(&mut original, ImageFormat::Jpeg).unwrap();
        let data_url = encode_preview(original.get_ref(), 600).unwrap();
        let bytes = STANDARD
            .decode(data_url.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap();
        let decoded = image::load_from_memory(&bytes).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (600, 315));
        let icon = encode_preview(original.get_ref(), 64).unwrap();
        let icon_bytes = STANDARD
            .decode(icon.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap();
        let icon = image::load_from_memory(&icon_bytes).unwrap();
        assert_eq!(icon.width(), 64);
        assert!(icon.height() <= 64);
    }

    #[test]
    fn rejects_dimensions_above_the_decode_limit() {
        let image = image::DynamicImage::new_rgb8(8193, 1);
        let mut bytes = Cursor::new(Vec::new());
        image.write_to(&mut bytes, ImageFormat::Png).unwrap();
        assert!(encode_preview(bytes.get_ref(), 600).is_none());
    }

    #[test]
    fn supports_large_social_preview_artwork() {
        let image = image::DynamicImage::new_rgba8(4168, 4168);
        let mut bytes = Cursor::new(Vec::new());
        image.write_to(&mut bytes, ImageFormat::Png).unwrap();
        let preview = encode_preview(bytes.get_ref(), 600).expect("legitimate 4K OG image");
        assert!(preview.starts_with("data:image/png;base64,"));
    }
}
