//! HTML parsing is deliberately separate from networking for deterministic
//! tests. No scripts execute; only inert metadata and raster image URLs leave.

use scraper::{Html, Selector};
use url::Url;

fn header_encoding(content_type: &str) -> Option<&'static encoding_rs::Encoding> {
    content_type.split(';').find_map(|part| {
        let (key, value) = part.trim().split_once('=')?;
        if !key.trim().eq_ignore_ascii_case("charset") {
            return None;
        }
        encoding_rs::Encoding::for_label(value.trim().trim_matches(['\'', '"']).as_bytes())
    })
}

pub(super) fn decode_html(bytes: &[u8], content_type: &str) -> String {
    let encoding = encoding_rs::Encoding::for_bom(bytes)
        .map(|(encoding, _)| encoding)
        .or_else(|| header_encoding(content_type))
        .or_else(|| {
            // HTML charset declarations must occur within the first 1024 bytes.
            let prefix = String::from_utf8_lossy(&bytes[..bytes.len().min(1024)]);
            let doc = Html::parse_document(&prefix);
            let selector = Selector::parse("meta").expect("static charset selector");
            doc.select(&selector).find_map(|node| {
                if let Some(charset) = node.value().attr("charset") {
                    return encoding_rs::Encoding::for_label(charset.as_bytes());
                }
                if node
                    .value()
                    .attr("http-equiv")
                    .is_some_and(|v| v.eq_ignore_ascii_case("content-type"))
                {
                    return node.value().attr("content").and_then(header_encoding);
                }
                None
            })
        })
        .unwrap_or(encoding_rs::UTF_8);
    encoding.decode(bytes).0.into_owned()
}

#[derive(Debug, Default)]
pub(super) struct ParsedMetadata {
    pub title: String,
    pub description: String,
    pub image: Option<String>,
    pub favicon: Option<String>,
}

fn clean(value: &str, limit: usize) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(limit)
        .collect()
}

pub(super) fn parse(html: &str, page_url: &Url) -> ParsedMetadata {
    let doc = Html::parse_document(html);
    let select = |selector: &str| Selector::parse(selector).expect("static metadata selector");
    let base = doc
        .select(&select("head base[href]"))
        .next()
        .and_then(|node| node.value().attr("href"))
        .and_then(|href| page_url.join(href).ok())
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .unwrap_or_else(|| page_url.clone());
    let metas: Vec<_> = doc.select(&select("head meta")).collect();
    let meta = |names: &[&str]| -> Option<String> {
        names.iter().find_map(|name| {
            metas.iter().find_map(|node| {
                let key = node
                    .value()
                    .attr("property")
                    .or_else(|| node.value().attr("name"))?;
                if !key.eq_ignore_ascii_case(name) {
                    return None;
                }
                let content = node.value().attr("content")?.trim();
                (!content.is_empty()).then(|| content.to_owned())
            })
        })
    };
    let resolve = |value: &str| {
        base.join(value)
            .ok()
            .filter(|url| matches!(url.scheme(), "http" | "https"))
            .map(|url| url.to_string())
    };
    let title = meta(&["og:title", "twitter:title"])
        .or_else(|| {
            doc.select(&select("head title"))
                .next()
                .map(|node| node.text().collect::<String>())
        })
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| page_url.host_str().unwrap_or(page_url.as_str()).to_owned());
    let image = meta(&[
        "og:image:secure_url",
        "og:image",
        "og:image:url",
        "twitter:image",
        "twitter:image:src",
    ])
    .and_then(|value| resolve(&value));
    let links: Vec<_> = doc.select(&select("head link[href]")).collect();
    let favicon = ["apple-touch-icon", "icon"]
        .iter()
        .find_map(|kind| {
            links.iter().find_map(|node| {
                let matches = node
                    .value()
                    .attr("rel")?
                    .split_ascii_whitespace()
                    .any(|rel| rel.eq_ignore_ascii_case(kind));
                if matches {
                    resolve(node.value().attr("href")?)
                } else {
                    None
                }
            })
        })
        .or_else(|| {
            page_url
                .join("/favicon.ico")
                .ok()
                .map(|url| url.to_string())
        });
    ParsedMetadata {
        title: clean(&title, 512),
        description: clean(
            &meta(&["og:description", "twitter:description", "description"]).unwrap_or_default(),
            2048,
        ),
        image,
        favicon,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_http_and_html_charsets() {
        let latin = b"<head><title>Caf\xe9</title></head>";
        assert!(decode_html(latin, "text/html; charset=iso-8859-1").contains("Café"));
        let declared = b"<head><meta charset='windows-1252'><title>Caf\xe9</title></head>";
        assert!(decode_html(declared, "text/html").contains("Café"));
        assert_eq!(decode_html("日本語".as_bytes(), "text/html"), "日本語");
    }

    fn parse_page(html: &str) -> ParsedMetadata {
        parse(
            html,
            &Url::parse("https://example.com/articles/page").unwrap(),
        )
    }

    #[test]
    fn extracts_og_entities_and_relative_urls() {
        let result = parse_page(
            r#"<head><title>Fallback</title><meta property="og:title" content="A &amp; B"><meta property="og:description" content="  Some   text "><meta property="og:image" content="../cover.png"><link rel="shortcut icon" href="/icon.png"></head>"#,
        );
        assert_eq!(result.title, "A & B");
        assert_eq!(result.description, "Some text");
        assert_eq!(
            result.image.as_deref(),
            Some("https://example.com/cover.png")
        );
        assert_eq!(
            result.favicon.as_deref(),
            Some("https://example.com/icon.png")
        );
    }

    #[test]
    fn supports_twitter_base_and_case_insensitive_keys() {
        let result = parse_page(
            r#"<head><base href="https://cdn.example.com/assets/"><meta NAME="TWITTER:TITLE" content="Twitter"><meta name="twitter:image" content="cover.jpg"></head>"#,
        );
        assert_eq!(result.title, "Twitter");
        assert_eq!(
            result.image.as_deref(),
            Some("https://cdn.example.com/assets/cover.jpg")
        );
    }

    #[test]
    fn missing_image_stays_absent_instead_of_resolving_to_page() {
        let result = parse_page("<head><title>  Normal   title </title><meta name='description' content='Plain'></head>");
        assert_eq!(result.title, "Normal title");
        assert_eq!(result.description, "Plain");
        assert!(result.image.is_none());
        assert_eq!(parse_page("<html></html>").title, "example.com");
        assert!(parse_page("<meta property='og:image' content=''>")
            .image
            .is_none());
    }

    #[test]
    fn bounds_text_and_rejects_active_image_schemes() {
        let result = parse_page(&format!("<head><title>{}</title><meta property='og:image' content='javascript:alert(1)'></head>", "x".repeat(1000)));
        assert_eq!(result.title.len(), 512);
        assert!(result.image.is_none());
    }
}
