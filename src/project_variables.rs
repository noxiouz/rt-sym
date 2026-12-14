//! Model validation and resolution of placement-local project variable references.

use crate::{invalid, Definition, DefinitionKind, Instance, ModelError};
use std::borrow::Cow;
use std::collections::BTreeMap;

pub(crate) fn validate_references(
    context: &str,
    variables: &BTreeMap<String, f64>,
    instance: &Instance,
    definition: &Definition,
) -> Result<(), ModelError> {
    if !instance.parameter_refs.is_empty()
        && matches!(definition.kind, DefinitionKind::Subsystem { .. })
    {
        return Err(invalid(
            context,
            "project variables can bind to leaf parameters only",
        ));
    }
    for (member, name) in &instance.parameter_refs {
        if !definition.parameters.contains_key(member) {
            return Err(invalid(
                context,
                format_args!("undeclared parameter reference {member:?}"),
            ));
        }
        referenced_value(context, variables, instance, member, name)?;
    }
    Ok(())
}

fn referenced_value(
    context: &str,
    variables: &BTreeMap<String, f64>,
    instance: &Instance,
    member: &str,
    name: &str,
) -> Result<f64, ModelError> {
    if instance.parameters.contains_key(member) {
        return Err(invalid(context, format_args!(
            "parameter {member:?} has a literal override and a reference to project variable {name:?}"
        )));
    }
    variables
        .get(name)
        .copied()
        .filter(|value| !name.is_empty() && value.is_finite())
        .ok_or_else(|| {
            invalid(
                context,
                format_args!(
                    "parameter {member:?} refers to missing or invalid project variable {name:?}"
                ),
            )
        })
}

pub(crate) fn resolved_overrides<'a>(
    context: &str,
    variables: &BTreeMap<String, f64>,
    instance: &'a Instance,
) -> Result<Cow<'a, BTreeMap<String, f64>>, ModelError> {
    if instance.parameter_refs.is_empty() {
        return Ok(Cow::Borrowed(&instance.parameters));
    }
    let mut values = instance.parameters.clone();
    for (member, name) in &instance.parameter_refs {
        let value = referenced_value(context, variables, instance, member, name)?;
        values.insert(member.clone(), value);
    }
    Ok(Cow::Owned(values))
}
