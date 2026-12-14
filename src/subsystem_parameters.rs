//! Saved direct-child parameter bindings for subsystem definitions.

use crate::{invalid, Definition, Endpoint, Graph, ModelError, SubsystemBindings};
use serde::de::{self, value::MapAccessDeserializer, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

/// One parameter on a direct child placement of the declaring subsystem.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct ParameterTarget {
    pub instance: String,
    pub member: String,
}

impl<'de> Deserialize<'de> for ParameterTarget {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Fields {
            instance: String,
            member: String,
        }

        struct NamedTarget;
        impl<'de> Visitor<'de> for NamedTarget {
            type Value = ParameterTarget;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a parameter target with named instance and member fields")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<ParameterTarget, M::Error> {
                let fields = Fields::deserialize(MapAccessDeserializer::new(map))?;
                Ok(ParameterTarget {
                    instance: fields.instance,
                    member: fields.member,
                })
            }
        }

        deserializer.deserialize_map(NamedTarget)
    }
}

impl<'de> Deserialize<'de> for SubsystemBindings {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct Fields {
            inputs: BTreeMap<String, Vec<Endpoint>>,
            outputs: BTreeMap<String, Endpoint>,
            #[serde(default)]
            parameters: BTreeMap<String, Vec<ParameterTarget>>,
        }

        struct Bindings;
        impl<'de> Visitor<'de> for Bindings {
            type Value = SubsystemBindings;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("named subsystem bindings or two legacy binding fields")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<SubsystemBindings, M::Error> {
                let fields = Fields::deserialize(MapAccessDeserializer::new(map))?;
                Ok(SubsystemBindings {
                    inputs: fields.inputs,
                    outputs: fields.outputs,
                    parameters: fields.parameters,
                })
            }

            fn visit_seq<S: SeqAccess<'de>>(
                self,
                mut seq: S,
            ) -> Result<SubsystemBindings, S::Error> {
                let inputs = seq
                    .next_element()?
                    .ok_or_else(|| de::Error::invalid_length(0, &self))?;
                let outputs = seq
                    .next_element()?
                    .ok_or_else(|| de::Error::invalid_length(1, &self))?;
                if seq.next_element::<de::IgnoredAny>()?.is_some() {
                    return Err(de::Error::custom(
                        "subsystem parameter bindings require named fields",
                    ));
                }
                Ok(SubsystemBindings {
                    inputs,
                    outputs,
                    parameters: BTreeMap::new(),
                })
            }
        }

        deserializer.deserialize_struct(
            "SubsystemBindings",
            &["inputs", "outputs", "parameters"],
            Bindings,
        )
    }
}

pub(crate) fn validate_bindings(
    context: &str,
    graph: &Graph,
    definition: &Definition,
    bindings: &SubsystemBindings,
    definitions: &BTreeMap<String, Definition>,
) -> Result<(), ModelError> {
    let mut owned = BTreeSet::new();
    for (member, targets) in &bindings.parameters {
        let where_ = format!("{context}, exposed parameter {member:?}");
        if !definition.parameters.contains_key(member) {
            return Err(invalid(&where_, "undeclared exposed parameter"));
        }
        for target in targets {
            let instance = graph.instances.get(&target.instance).ok_or_else(|| {
                invalid(
                    &where_,
                    format_args!("parameter target has unknown child {:?}", target.instance),
                )
            })?;
            if !definitions[&instance.definition]
                .parameters
                .contains_key(&target.member)
            {
                return Err(invalid(
                    &where_,
                    format_args!(
                        "parameter target {:?}.{:?} is undeclared",
                        target.instance, target.member,
                    ),
                ));
            }
            if !owned.insert(target) {
                return Err(invalid(
                    &where_,
                    format_args!(
                        "parameter target {:?}.{:?} already has a parent binding",
                        target.instance, target.member,
                    ),
                ));
            }
            if instance.parameters.contains_key(&target.member)
                || instance.parameter_refs.contains_key(&target.member)
            {
                return Err(invalid(&where_, format_args!(
                    "parameter target {:?}.{:?} already has a literal override or project variable reference",
                    target.instance, target.member,
                )));
            }
        }
    }
    Ok(())
}
