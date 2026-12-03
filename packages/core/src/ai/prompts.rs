// Shared, compile-time prompt library for in-app providers and MCP clients.
pub const SYSTEM_PROMPT: &str = concat!(
    include_str!("../../../../constant/prompts/base.md"),
    "\n",
    include_str!("../../../../constant/prompts/pages.md"),
    "\n",
    include_str!("../../../../constant/prompts/system-design.md"),
    "\n",
    include_str!("../../../../constant/prompts/notes.md"),
    "\n",
    include_str!("../../../../constant/prompts/programming.md"),
    "\n",
    include_str!("../../../../constant/prompts/svg.md"),
);

pub fn mcp_instructions() -> String {
    format!(
        "MCP callers: use the available tools and resources oort://active-canvas/outline.json \
         and oort://active-canvas/image.png. For destructive tools, surface requires_confirmation \
         in your client and re-send with confirmed:true only after user approval.\n\n{SYSTEM_PROMPT}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_library_contains_each_task_and_page_contract() {
        for section in [
            "# Oort canvas assistant",
            "# Page-aware layout",
            "# System-design diagrams",
            "# Notes and summaries",
            "# Programming explanations",
            "# Custom SVG visuals",
        ] {
            assert!(SYSTEM_PROMPT.contains(section), "missing {section}");
        }
        for field in ["get_canvas", "canvas.active_sheet", "page_bounds", "add_page", "parentId"] {
            assert!(SYSTEM_PROMPT.contains(field), "missing {field}");
        }
        assert!(SYSTEM_PROMPT.split_whitespace().count() < 1200);
    }

    #[test]
    fn responses_requests_use_the_shared_library() {
        let request = crate::ai::chatgpt::responses::request_body("test-model", &[], None);
        assert_eq!(
            request["instructions"].as_str().unwrap().trim(),
            SYSTEM_PROMPT.trim()
        );
    }

    #[test]
    fn mcp_instructions_include_the_same_library_and_confirmation_contract() {
        let instructions = mcp_instructions();
        assert!(instructions.ends_with(SYSTEM_PROMPT));
        assert!(instructions.contains("requires_confirmation"));
        assert!(instructions.contains("oort://active-canvas/outline.json"));
    }
}
