//! The versioned block diagram and scalar block evaluation for rt-sym clients.

pub mod blocks;
mod delay;
pub mod diagram;
pub mod equations;
mod pid;
pub mod run;
mod sampled_signal;
mod sine;
pub mod solver;
mod transfer;

use serde::de::{self, value::MapAccessDeserializer, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

pub const FORMAT_VERSION: u32 = 1;
const FEATURE_FORMAT_VERSION: u32 = 2;
const BLOCK_DISABLE_FEATURE: &str = "block_disable";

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

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SubsystemBindings {
    /// An exposed input may drive multiple internal inputs.
    pub inputs: BTreeMap<String, Vec<Endpoint>>,
    pub outputs: BTreeMap<String, Endpoint>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Instance {
    pub definition: String,
    pub parameters: BTreeMap<String, f64>,
    pub initial_state: BTreeMap<String, f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disabled: Option<DisabledMode>,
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
                        "disabled placements require named instance fields",
                    ));
                }
                Ok(Instance {
                    definition,
                    parameters,
                    initial_state,
                    disabled: None,
                })
            }
        }

        deserializer.deserialize_struct(
            "Instance",
            &["definition", "parameters", "initial_state", "disabled"],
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
        let wire: WireDocument<_, _> = serde_json::from_str(json).map_err(ModelError::Json)?;
        let document = Self {
            version: wire.version,
            definitions: wire.definitions,
            root: wire.root,
        };
        match (document.version, wire.required_features.as_deref(), document.has_disabled()) {
            (FORMAT_VERSION, None, false) => {}
            (FEATURE_FORMAT_VERSION, Some([feature]), true) if feature == BLOCK_DISABLE_FEATURE => {}
            _ => return Err(ModelError::InvalidModel(
                "invalid required_features: version 2 requires exactly [\"block_disable\"] and at least one disabled placement; version 1 permits neither".into()
            )),
        }
        document.validate()?;
        Ok(document)
    }

    /// Validate the document before serializing it as JSON.
    pub fn to_json(&self) -> Result<String, ModelError> {
        self.validate()?;
        let (version, required_features) = if self.has_disabled() {
            (
                FEATURE_FORMAT_VERSION,
                Some(vec![BLOCK_DISABLE_FEATURE.to_owned()]),
            )
        } else {
            (FORMAT_VERSION, None)
        };
        let wire = WireDocument {
            version,
            required_features,
            definitions: &self.definitions,
            root: &self.root,
        };
        serde_json::to_string_pretty(&wire).map_err(ModelError::Json)
    }

    fn has_disabled(&self) -> bool {
        std::iter::once(&self.root)
            .chain(
                self.definitions
                    .values()
                    .filter_map(|definition| match &definition.kind {
                        DefinitionKind::Subsystem { graph, .. } => Some(graph),
                        _ => None,
                    }),
            )
            .any(|graph| {
                graph
                    .instances
                    .values()
                    .any(|instance| instance.disabled.is_some())
            })
    }

    pub fn validate(&self) -> Result<(), ModelError> {
        check_version(self.version)?;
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
struct WireDocument<Definitions, Root> {
    version: u32,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    required_features: Option<Vec<String>>,
    definitions: Definitions,
    root: Root,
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
