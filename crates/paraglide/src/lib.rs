#![forbid(unsafe_code)]

//! Paraglide — append-only visual feedback log with Honeycomb coordination,
//! zero-LLM Hub, private authenticated blobs, transparent local `dev` mode,
//! and a 6-tool stdio MCP server.

pub mod domain;
pub mod hub;
pub mod mcp;
pub mod store;
