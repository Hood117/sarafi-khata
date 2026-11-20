//! Optional auto-generated movement descriptions (SystemSetting `app.autoDescription`).
//!
//! When off, forms leave description fields empty for the user; non-empty user text
//! is stored as-is. Empty descriptions still fall back to system wording on save.

use rusqlite::{Connection, OptionalExtension};

use crate::error::AppError;

pub const AUTO_DESCRIPTION_KEY: &str = "app.autoDescription";

fn read_auto_description_raw(conn: &Connection) -> Result<Option<String>, AppError> {
  let exists: bool = conn.query_row(
    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='SystemSetting')",
    [],
    |row| row.get(0),
  )?;
  if !exists {
    return Ok(None);
  }
  Ok(
    conn
      .query_row(
        "SELECT value FROM SystemSetting WHERE key = ?1",
        [AUTO_DESCRIPTION_KEY],
        |row| row.get(0),
      )
      .optional()?,
  )
}

/// Default is **on** (existing auto-fill behavior) when the setting is missing.
pub fn is_auto_description_enabled(conn: &Connection) -> Result<bool, AppError> {
  match read_auto_description_raw(conn)? {
    None => Ok(true),
    Some(raw) => {
      let v = raw.trim().to_ascii_lowercase();
      Ok(matches!(v.as_str(), "on" | "true" | "1" | "yes"))
    }
  }
}

pub fn normalize_auto_description(raw: &str) -> Result<&'static str, AppError> {
  match raw.trim().to_ascii_lowercase().as_str() {
    "on" | "true" | "1" | "yes" => Ok("on"),
    "off" | "false" | "0" | "no" => Ok("off"),
    _ => Err(AppError::Validation(
      "autoDescription must be on or off.".into(),
    )),
  }
}
