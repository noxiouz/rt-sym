//! The versioned block diagram and scalar block evaluation for rt-sym clients.

pub mod blocks;
mod checkpoint;
mod delay;
pub mod diagram;
mod discrete;
mod equation_functions;
pub mod equations;
pub mod experiment;
mod logic;
mod pid;
mod project_variables;
pub mod run;
mod sampled_signal;
mod sine;
pub mod solver;
mod subsystem_parameters;
mod transfer;

use serde::de::{self, value::MapAccessDeserializer, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

pub const FORMAT_VERSION: u32 = 1;
const FEATURE_FORMAT_VERSION: u32 = 2;
const BLOCK_DISABLE_FEATURE: &str = "block_disable";
const PROJECT_VARIABLES_FEATURE: &str = "project_variables";
const SUBSYSTEM_PARAMETERS_FEATURE: &str = "subsystem_parameters";
pub use subsystem_parameters::ParameterTarget;

/// A model document with checked JSON conversion through [Self::from_json] and [Self::to_json].
///
/// ```compile_fail
/// use rt_sym::Document;
/// let _: Document = serde_json::from_str("{}").unwrap();
/// ```
///
/// ```compile_fail
/// use rt_sym::Document;
/// fn save(document: &Document) {
///     serde_json::to_string(document).unwrap();
/// }
/// ```
#[derive(Debug, Clone, PartialEq)]
pub struct Document {
    pub version: u32,
    pub definitions: BTreeMap<String, Definition>,
    pub root: Graph,
    pub project_variables: BTreeMap<String, f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Graph {
    pub instances: BTreeMap<String, Instance>,
    pub connections: Vec<Connection>,
}

impl<'de> Deserialize<'de> for Graph {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct Fields {
            instances: BTreeMap<String, Instance>,
            connections: Vec<Connection>,
        }

        struct NamedGraph;
        impl<'de> Visitor<'de> for NamedGraph {
            type Value = Graph;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a graph with named instances and connections fields")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Graph, M::Error> {
                let fields = Fields::deserialize(MapAccessDeserializer::new(map))?;
                Ok(Graph {
                    instances: fields.instances,
                    connections: fields.connections,
                })
            }
        }

        deserializer.deserialize_map(NamedGraph)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Definition {
    pub inputs: BTreeSet<String>,
    pub outputs: BTreeSet<String>,
    pub parameters: BTreeMap<String, f64>,
    pub initial_state: BTreeMap<String, f64>,
    #[serde(flatten)]
    pub kind: DefinitionKind,
}

impl<'de> Deserialize<'de> for Definition {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct RawDefinition {
            inputs: Vec<String>,
            outputs: Vec<String>,
            parameters: BTreeMap<String, f64>,
            initial_state: BTreeMap<String, f64>,
            #[serde(flatten)]
            kind: DefinitionKind,
        }

        let raw = RawDefinition::deserialize(deserializer)?;
        let exact_ports = match &raw.kind {
            DefinitionKind::BuiltIn { operation }
                if matches!(operation.as_str(), "mux" | "demux" | "sampled_signal") =>
            {
                Some(operation.as_str())
            }
            _ => None,
        };
        let collect = |names: Vec<String>, side| {
            if let Some(operation) = exact_ports {
                let mut ports = BTreeSet::new();
                for name in names {
                    if ports.contains(&name) {
                        return Err(serde::de::Error::custom(format!(
                            "{operation} repeats {side} port {name:?}"
                        )));
                    }
                    ports.insert(name);
                }
                Ok(ports)
            } else {
                Ok(names.into_iter().collect())
            }
        };
        Ok(Self {
            inputs: collect(raw.inputs, "input")?,
            outputs: collect(raw.outputs, "output")?,
            parameters: raw.parameters,
            initial_state: raw.initial_state,
            kind: raw.kind,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DefinitionKind {
    BuiltIn {
        operation: String,
    },
    Equation {
        source: String,
    },
    Subsystem {
        graph: Graph,
        bindings: SubsystemBindings,
    },
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct SubsystemBindings {
    /// An exposed input may drive multiple internal inputs.
    pub inputs: BTreeMap<String, Vec<Endpoint>>,
    pub outputs: BTreeMap<String, Endpoint>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub parameters: BTreeMap<String, Vec<ParameterTarget>>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Instance {
    pub definition: String,
    pub parameters: BTreeMap<String, f64>,
    pub initial_state: BTreeMap<String, f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disabled: Option<DisabledMode>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub parameter_refs: BTreeMap<String, String>,
}

impl<'de> Deserialize<'de> for Instance {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct Named {
            definition: String,
            parameters: BTreeMap<String, f64>,
            initial_state: BTreeMap<String, f64>,
            #[serde(default, deserialize_with = "present")]
            disabled: Option<DisabledMode>,
            #[serde(default)]
            parameter_refs: BTreeMap<String, String>,
        }

        struct Placed;
        impl<'de> Visitor<'de> for Placed {
            type Value = Instance;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a named placement or three legacy instance fields")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Instance, M::Error> {
                let named = Named::deserialize(MapAccessDeserializer::new(map))?;
                Ok(Instance {
                    definition: named.definition,
                    parameters: named.parameters,
                    initial_state: named.initial_state,
                    disabled: named.disabled,
                    parameter_refs: named.parameter_refs,
                })
            }

            fn visit_seq<S: SeqAccess<'de>>(self, mut seq: S) -> Result<Instance, S::Error> {
                let definition = seq
                    .next_element()?
                    .ok_or_else(|| de::Error::invalid_length(0, &self))?;
                let parameters = seq
                    .next_element()?
                    .ok_or_else(|| de::Error::invalid_length(1, &self))?;
                let initial_state = seq
                    .next_element()?
                    .ok_or_else(|| de::Error::invalid_length(2, &self))?;
                if seq.next_element::<de::IgnoredAny>()?.is_some() {
                    return Err(de::Error::custom(
                        "extended placements require named instance fields",
                    ));
                }
                Ok(Instance {
                    definition,
                    parameters,
                    initial_state,
                    disabled: None,
                    parameter_refs: BTreeMap::new(),
                })
            }
        }

        deserializer.deserialize_struct(
            "Instance",
            &[
                "definition",
                "parameters",
                "initial_state",
                "disabled",
                "parameter_refs",
            ],
            Placed,
        )
    }
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", try_from = "String")]
pub enum DisabledMode {
    Zero,
    Bypass,
}

impl TryFrom<String> for DisabledMode {
    type Error = &'static str;

    fn try_from(mode: String) -> Result<Self, Self::Error> {
        match mode.as_str() {
            "zero" => Ok(Self::Zero),
            "bypass" => Ok(Self::Bypass),
            _ => Err("disabled mode must be 'zero' or 'bypass'"),
        }
    }
}

// A missing optional field and an explicitly null field have different meanings on disk.
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Endpoint {
    pub instance: String,
    pub port: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Connection {
    pub source: Endpoint,
    pub destination: Endpoint,
}

#[derive(Debug)]
pub enum ModelError {
    Json(serde_json::Error),
    UnsupportedVersion(u32),
    InvalidModel(String),
}

impl fmt::Display for ModelError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Json(error) => error.fmt(f),
            Self::UnsupportedVersion(version) => {
                write!(
                    f,
                    "unsupported model format version {version}; expected {FORMAT_VERSION} or {FEATURE_FORMAT_VERSION}"
                )
            }
            Self::InvalidModel(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for ModelError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Json(error) => Some(error),
            _ => None,
        }
    }
}

impl Document {
    /// Load a JSON document and validate its format and graph references.
    pub fn from_json(json: &str) -> Result<Self, ModelError> {
        let version: Version = serde_json::from_str(json).map_err(ModelError::Json)?;
        check_version(version.version)?;
        let wire: WireDocument<_, _, _> = serde_json::from_str(json).map_err(ModelError::Json)?;
        let document = Self {
            version: wire.version,
            definitions: wire.definitions,
            root: wire.root,
            project_variables: wire.project_variables.unwrap_or_default(),
        };
        let expected = document.required_features();
        let valid = if expected.is_empty() {
            document.version == FORMAT_VERSION && wire.required_features.is_none()
        } else {
            document.version == FEATURE_FORMAT_VERSION
                && wire.required_features.as_ref().is_some_and(|features| {
                    features
                        .iter()
                        .map(String::as_str)
                        .eq(expected.iter().copied())
                })
        };
        if !valid {
            return Err(ModelError::InvalidModel(format!(
                "invalid required_features: model content requires {expected:?} in canonical order for version 2; version 1 requires no features"
            )));
        }
        document.validate()?;
        Ok(document)
    }

    /// Validate the document before serializing it as JSON.
    pub fn to_json(&self) -> Result<String, ModelError> {
        self.validate()?;
        let features = self.required_features();
        let (version, required_features) = if !features.is_empty() {
            (
                FEATURE_FORMAT_VERSION,
                Some(features.into_iter().map(str::to_owned).collect()),
            )
        } else {
            (FORMAT_VERSION, None)
        };
        let wire = WireDocument {
            version,
            required_features,
            definitions: &self.definitions,
            root: &self.root,
            project_variables: (!self.project_variables.is_empty())
                .then_some(&self.project_variables),
        };
        serde_json::to_string_pretty(&wire).map_err(ModelError::Json)
    }

    fn required_features(&self) -> Vec<&'static str> {
        let mut disabled = false;
        let mut variables = !self.project_variables.is_empty();
        for instance in std::iter::once(&self.root)
            .chain(
                self.definitions
                    .values()
                    .filter_map(|definition| match &definition.kind {
                        DefinitionKind::Subsystem { graph, .. } => Some(graph),
                        _ => None,
                    }),
            )
            .flat_map(|graph| graph.instances.values())
        {
            disabled |= instance.disabled.is_some();
            variables |= !instance.parameter_refs.is_empty();
        }
        [
            (disabled, BLOCK_DISABLE_FEATURE),
            (variables, PROJECT_VARIABLES_FEATURE),
            (self.definitions.values().any(|definition| matches!(&definition.kind,
                DefinitionKind::Subsystem { bindings, .. } if !definition.parameters.is_empty() || !bindings.parameters.is_empty())),
                SUBSYSTEM_PARAMETERS_FEATURE),
        ]
        .into_iter()
        .filter_map(|(present, feature)| present.then_some(feature))
        .collect()
    }

    pub fn validate(&self) -> Result<(), ModelError> {
        check_version(self.version)?;
        for (name, value) in &self.project_variables {
            if name.is_empty() || !value.is_finite() {
                return Err(invalid(
                    "project variables",
                    format_args!("expected a nonempty name and finite value for {name:?}"),
                ));
            }
        }
        self.validate_graph("root graph", &self.root, None)?;
        for (id, definition) in &self.definitions {
            let context = format!("definition {id:?}");
            validate_values(&context, "parameter", &definition.parameters, None)?;
            validate_values(&context, "initial state", &definition.initial_state, None)?;
            if let DefinitionKind::Subsystem { graph, bindings } = &definition.kind {
                let context = format!("subsystem {id:?} graph");
                self.validate_graph(&context, graph, Some((definition, bindings)))?;
            }
        }
        Ok(())
    }

    fn validate_graph(
        &self,
        context: &str,
        graph: &Graph,
        subsystem: Option<(&Definition, &SubsystemBindings)>,
    ) -> Result<(), ModelError> {
        for (id, instance) in &graph.instances {
            let location = format!("{context}, instance {id:?}");
            let definition = self.definitions.get(&instance.definition).ok_or_else(|| {
                invalid(
                    &location,
                    format_args!("unknown definition {:?}", instance.definition),
                )
            })?;
            validate_values(
                &location,
                "parameter",
                &instance.parameters,
                Some(&definition.parameters),
            )?;
            project_variables::validate_references(
                &location,
                &self.project_variables,
                instance,
                definition,
            )?;
            validate_values(
                &location,
                "initial state",
                &instance.initial_state,
                Some(&definition.initial_state),
            )?;
        }

        let mut drivers = BTreeSet::new();
        if let Some((definition, bindings)) = subsystem {
            self.validate_bindings(context, graph, definition, bindings, &mut drivers)?;
            subsystem_parameters::validate_bindings(
                context,
                graph,
                definition,
                bindings,
                &self.definitions,
            )?;
        }
        for (index, connection) in graph.connections.iter().enumerate() {
            let location = format!(
                "{context}, connection {index} ({:?}.{:?} -> {:?}.{:?})",
                connection.source.instance,
                connection.source.port,
                connection.destination.instance,
                connection.destination.port
            );
            self.validate_endpoint(&location, graph, &connection.source, Direction::Output)?;
            self.validate_endpoint(&location, graph, &connection.destination, Direction::Input)?;
            if !drivers.insert(&connection.destination) {
                return Err(invalid(&location, "input already has a driver"));
            }
        }
        Ok(())
    }

    fn validate_bindings<'a>(
        &self,
        context: &str,
        graph: &Graph,
        definition: &Definition,
        bindings: &'a SubsystemBindings,
        drivers: &mut BTreeSet<&'a Endpoint>,
    ) -> Result<(), ModelError> {
        for (port, targets) in &bindings.inputs {
            let location = format!("{context}, exposed input {port:?}");
            if !definition.inputs.contains(port) {
                return Err(invalid(&location, "undeclared exposed input"));
            }
            for target in targets {
                self.validate_endpoint(&location, graph, target, Direction::Input)?;
                if !drivers.insert(target) {
                    return Err(invalid(
                        &location,
                        format_args!("input {target:?} already has a driver"),
                    ));
                }
            }
        }
        for (port, source) in &bindings.outputs {
            let location = format!("{context}, exposed output {port:?}");
            if !definition.outputs.contains(port) {
                return Err(invalid(&location, "undeclared exposed output"));
            }
            self.validate_endpoint(&location, graph, source, Direction::Output)?;
        }
        for port in &definition.outputs {
            if !bindings.outputs.contains_key(port) {
                return Err(invalid(
                    context,
                    format_args!("exposed output {port:?} has no binding"),
                ));
            }
        }
        Ok(())
    }

    fn validate_endpoint(
        &self,
        context: &str,
        graph: &Graph,
        endpoint: &Endpoint,
        direction: Direction,
    ) -> Result<(), ModelError> {
        let instance = graph.instances.get(&endpoint.instance).ok_or_else(|| {
            invalid(
                context,
                format_args!("unknown instance {:?}", endpoint.instance),
            )
        })?;
        // validate_graph checks definition references before validating endpoints.
        let definition = &self.definitions[&instance.definition];
        let (expected, opposite, label, opposite_label) = match direction {
            Direction::Input => (&definition.inputs, &definition.outputs, "input", "output"),
            Direction::Output => (&definition.outputs, &definition.inputs, "output", "input"),
        };
        if expected.contains(&endpoint.port) {
            Ok(())
        } else if opposite.contains(&endpoint.port) {
            Err(invalid(
                context,
                format_args!("{endpoint:?} is an {opposite_label}; expected an {label}"),
            ))
        } else {
            Err(invalid(
                context,
                format_args!("unknown port on {endpoint:?}; expected an {label}"),
            ))
        }
    }
}

enum Direction {
    Input,
    Output,
}

#[derive(Deserialize)]
struct Version {
    version: u32,
}

#[derive(Serialize, Deserialize)]
struct WireDocument<Definitions, Root, Variables> {
    version: u32,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    required_features: Option<Vec<String>>,
    definitions: Definitions,
    root: Root,
    #[serde(
        default,
        deserialize_with = "present",
        bound(deserialize = "Variables: Deserialize<'de>"),
        skip_serializing_if = "Option::is_none"
    )]
    project_variables: Option<Variables>,
}

fn check_version(version: u32) -> Result<(), ModelError> {
    if matches!(version, FORMAT_VERSION | FEATURE_FORMAT_VERSION) {
        Ok(())
    } else {
        Err(ModelError::UnsupportedVersion(version))
    }
}

fn validate_values(
    context: &str,
    kind: &str,
    values: &BTreeMap<String, f64>,
    declarations: Option<&BTreeMap<String, f64>>,
) -> Result<(), ModelError> {
    for (name, value) in values {
        if declarations.is_some_and(|names| !names.contains_key(name)) {
            return Err(invalid(context, format_args!("undeclared {kind} {name:?}")));
        }
        if !value.is_finite() {
            return Err(invalid(context, format_args!("non-finite {kind} {name:?}")));
        }
    }
    Ok(())
}

fn invalid(context: &str, reason: impl fmt::Display) -> ModelError {
    ModelError::InvalidModel(format!("{context}: {reason}"))
}
