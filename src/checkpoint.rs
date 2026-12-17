//! Bounded allocation helpers for the cold checkpoint path.

use crate::blocks::BlockError;
use std::collections::TryReserveError;
use std::mem::size_of;

pub(crate) fn reservation(error: TryReserveError) -> BlockError {
    BlockError::new(format!("could not reserve checkpoint data: {error}"))
}

#[derive(Default)]
pub(crate) struct Size(usize);

impl Size {
    pub(crate) fn add(&mut self, bytes: usize) -> Result<(), BlockError> {
        self.0 = self.0.checked_add(bytes).ok_or_else(overflow)?;
        Ok(())
    }

    pub(crate) fn array<T>(&mut self, length: usize) -> Result<(), BlockError> {
        self.add(length.checked_mul(size_of::<T>()).ok_or_else(overflow)?)
    }

    pub(crate) fn bytes(&self) -> usize {
        self.0
    }
}

pub(crate) fn overflow() -> BlockError {
    BlockError::new("checkpoint size exceeds the supported range")
}

pub(crate) fn collect<T>(
    values: impl ExactSizeIterator<Item = Result<T, BlockError>>,
) -> Result<Vec<T>, BlockError> {
    let mut result = Vec::new();
    result
        .try_reserve_exact(values.len())
        .map_err(reservation)?;
    for value in values {
        result.push(value?);
    }
    Ok(result)
}

pub(crate) fn copy<T: Copy>(values: &[T]) -> Result<Vec<T>, BlockError> {
    collect(values.iter().copied().map(Ok))
}

pub(crate) fn string(value: &str) -> Result<String, BlockError> {
    let mut result = String::new();
    result.try_reserve_exact(value.len()).map_err(reservation)?;
    result.push_str(value);
    Ok(result)
}
