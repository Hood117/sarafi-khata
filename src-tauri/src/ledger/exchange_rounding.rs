//! Optional whole-number rounding for auto-calculated exchange amounts
//! (SystemSetting `app.exchangeRounding`).
//!
//! When on: fraction below 0.5 drops; 0.5 or higher goes to the next whole number.
//! When off (default): keep the exact calculated amount.

use rusqlite::{Connection, OptionalExtension};

use crate::error::AppError;

pub const EXCHANGE_ROUNDING_KEY: &str = "app.exchangeRounding";

fn read_exchange_rounding_raw(conn: &Connection) -> Result<Option<String>, AppError> {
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
        [EXCHANGE_ROUNDING_KEY],
        |row| row.get(0),
      )
      .optional()?,
  )
}

/// Default is **off** (exact calculated amounts) when the setting is missing.
pub fn is_exchange_rounding_enabled(conn: &Connection) -> Result<bool, AppError> {
  match read_exchange_rounding_raw(conn)? {
    None => Ok(false),
    Some(raw) => {
      let v = raw.trim().to_ascii_lowercase();
      Ok(matches!(v.as_str(), "on" | "true" | "1" | "yes"))
    }
  }
}

pub fn normalize_exchange_rounding(raw: &str) -> Result<&'static str, AppError> {
  match raw.trim().to_ascii_lowercase().as_str() {
    "on" | "true" | "1" | "yes" => Ok("on"),
    "off" | "false" | "0" | "no" => Ok("off"),
    _ => Err(AppError::Validation(
      "exchangeRounding must be on or off.".into(),
    )),
  }
}
