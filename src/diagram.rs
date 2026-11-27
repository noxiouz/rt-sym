//! Compilation and evaluation of connected blocks and subsystem instances.

use crate::blocks::{BlockError, BlockEvaluator, BuiltIn, Evaluation, Sample, Values};
use crate::equations::{CompiledEquation, EquationInstance};
use crate::{Definition, DefinitionKind, Document, Graph, Instance, SubsystemBindings};
use std::collections::{btree_map, BTreeMap, BTreeSet};
use std::fmt;

#[path = "standalone/export.rs"]
pub mod standalone;

/// An output port or continuous state on a qualified instance path.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct QualifiedName {
    pub instance: Vec<String>,
    pub member: String,
}

impl fmt::Display for QualifiedName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}.{:?}", self.instance, self.member)
    }
}

/// All named signals and continuous-state derivatives at one evaluation.
#[derive(Debug)]
pub struct Snapshot {
    pub signals: BTreeMap<QualifiedName, f64>,
    /// Derivatives use the same slots as [CompiledDiagram::initial_state].
    pub derivatives: Vec<f64>,
}

/// A deterministic evaluation order with independent per-instance sampled history.
#[derive(Debug)]
pub struct CompiledDiagram {
    leaves: Vec<Leaf>,
    outputs: Vec<Output>,
    order: Vec<usize>,
    signal_slots: BTreeMap<QualifiedName, usize>,
    state_slots: BTreeMap<QualifiedName, usize>,
    initial_state: Vec<f64>,
}

#[derive(Debug)]
struct Leaf {
    path: Vec<String>,
    block: Executable,
    inputs: BTreeMap<String, usize>,
    states: BTreeMap<String, usize>,
}

#[derive(Debug)]
enum Executable {
    BuiltIn(BuiltIn),
    Equation(EquationInstance),
}

impl Executable {
    fn evaluator(&self) -> &dyn BlockEvaluator {
        match self {
            Self::BuiltIn(block) => block,
            Self::Equation(block) => block,
        }
    }

    fn initial_state(&self) -> &Values {
        match self {
            Self::BuiltIn(block) => block.initial_state(),
            Self::Equation(block) => block.initial_state(),
        }
    }

    fn replace_parameter(&mut self, name: &str, value: f64) -> Result<f64, BlockError> {
        match self {
            Self::BuiltIn(block) => block.replace_parameter(name, value),
            Self::Equation(block) => block.replace_parameter(name, value),
        }
    }

    fn validate_derivative_inputs(&self, leaf: &Leaf, state: &str) -> Result<(), BlockError> {
        match self {
            Self::BuiltIn(block) => {
                if let Some(input) = block.derivative_input() {
                    leaf.require_input(input)?;
                }
            }
            Self::Equation(block) => {
                for input in block.derivative_inputs(state)? {
                    leaf.require_input(input)?;
                }
            }
        }
        Ok(())
    }
}

impl Leaf {
    fn require_input(&self, input: &str) -> Result<usize, BlockError> {
        self.inputs.get(input).copied().ok_or_else(|| {
            BlockError::new(format!(
                "unconnected required input {}",
                qualify(&self.path, input)
            ))
        })
    }
}

#[derive(Debug)]
struct Output {
    name: QualifiedName,
    leaf: usize,
    inputs: BTreeMap<String, usize>,
}

#[derive(Default)]
struct Ports {
    inputs: BTreeMap<String, Vec<LeafInput>>,
    outputs: BTreeMap<String, usize>,
}

#[derive(Clone)]
struct LeafInput {
    leaf: usize,
    name: String,
}

struct Compiler<'a> {
    document: &'a Document,
    equation_definitions: BTreeMap<String, CompiledEquation>,
    diagram: CompiledDiagram,
}

impl CompiledDiagram {
    /// Validate and compile the model from the root graph.
    pub fn compile(document: &Document) -> Result<Self, BlockError> {
        document
            .validate()
            .map_err(|error| BlockError::new(error.to_string()))?;
        let mut compiler = Compiler {
            document,
            equation_definitions: BTreeMap::new(),
            diagram: Self {
                leaves: Vec::new(),
                outputs: Vec::new(),
                order: Vec::new(),
                signal_slots: BTreeMap::new(),
                state_slots: BTreeMap::new(),
                initial_state: Vec::new(),
            },
        };
        compiler.expand_root()?;
        let mut diagram = compiler.diagram;
        for output in &mut diagram.outputs {
            let leaf = &diagram.leaves[output.leaf];
            for input in leaf.block.evaluator().output_inputs(&output.name.member)? {
                output
                    .inputs
                    .insert(input.clone(), leaf.require_input(input)?);
            }
        }
        for leaf in &diagram.leaves {
            for state in leaf.states.keys() {
                leaf.block.validate_derivative_inputs(leaf, state)?;
            }
        }
        diagram.order = output_order(&diagram.outputs)?;
        Ok(diagram)
    }

    pub fn initial_state(&self) -> &[f64] {
        &self.initial_state
    }

    pub fn state_slot(&self, name: &QualifiedName) -> Option<usize> {
        self.state_slots.get(name).copied()
    }

    pub(crate) fn state_slots(&self) -> impl Iterator<Item = (&QualifiedName, usize)> {
        self.state_slots.iter().map(|(name, &slot)| (name, slot))
    }

    pub(crate) fn edit_parameter(
        &mut self,
        parameter: &QualifiedName,
        value: f64,
        time: f64,
        state: &[f64],
    ) -> Result<Snapshot, BlockError> {
        let index = self
            .leaves
            .iter()
            .position(|leaf| leaf.path == parameter.instance)
            .ok_or_else(|| {
                BlockError::new(format!("unknown executable leaf {:?}", parameter.instance))
            })?;
        let previous = self.leaves[index]
            .block
            .replace_parameter(&parameter.member, value)
            .map_err(|error| at(format!("parameter {parameter}"), error))?;
        let result = self.evaluate(time, state);
        if result.is_err() {
            self.leaves[index]
                .block
                .replace_parameter(&parameter.member, previous)
                .expect("previous parameter is valid");
        }
        result.map_err(|error| at(format!("parameter {parameter}"), error))
    }

    /// Evaluate without changing any sampled history.
    pub fn evaluate(&self, time: f64, state: &[f64]) -> Result<Snapshot, BlockError> {
        self.evaluate_sample(time, state, false)
            .map(|(snapshot, _)| snapshot)
    }

    /// Commit all sampled history after the entire candidate succeeds.
    pub fn accept_sample(&mut self, time: f64, state: &[f64]) -> Result<Snapshot, BlockError> {
        self.commit(time, state, false)
    }

    /// Seed sampled history from scratch, retaining old history on evaluation failure.
    /// The caller supplies the desired initial continuous state.
    pub fn restart(&mut self, time: f64, state: &[f64]) -> Result<Snapshot, BlockError> {
        self.commit(time, state, true)
    }

    fn commit(&mut self, time: f64, state: &[f64], restart: bool) -> Result<Snapshot, BlockError> {
        let (snapshot, samples) = self.evaluate_sample(time, state, restart)?;
        for (leaf, sample) in samples {
            if let Executable::BuiltIn(block) = &mut self.leaves[leaf].block {
                block.commit_sample(sample);
            }
        }
        Ok(snapshot)
    }

    fn evaluate_sample(
        &self,
        time: f64,
        state: &[f64],
        restart: bool,
    ) -> Result<(Snapshot, Vec<(usize, Sample)>), BlockError> {
        if !time.is_finite() {
            return Err(BlockError::new("non-finite diagram evaluation time"));
        }
        if state.len() != self.initial_state.len() {
            return Err(BlockError::new(format!(
                "expected {} continuous state values, received {}",
                self.initial_state.len(),
                state.len()
            )));
        }
        for (name, &slot) in &self.state_slots {
            if !state[slot].is_finite() {
                return Err(BlockError::new(format!(
                    "non-finite continuous state {name}"
                )));
            }
        }
        let states: Vec<Values> = self
            .leaves
            .iter()
            .map(|leaf| collect_values(&leaf.states, state))
            .collect();
        let mut signals = vec![0.0; self.outputs.len()];
        let mut samples = Vec::new();
        for &slot in &self.order {
            let output = &self.outputs[slot];
            let leaf = &self.leaves[output.leaf];
            let inputs = collect_values(&output.inputs, &signals);
            let values = Evaluation {
                time,
                inputs: &inputs,
                state: &states[output.leaf],
            };
            let context = || format!("output {}", output.name);
            if let Executable::BuiltIn(block) = &leaf.block {
                if let Some(sample) = block
                    .stage_sample(&values, restart)
                    .map_err(|error| at(context(), error))?
                {
                    signals[slot] = sample.output;
                    samples.push((output.leaf, sample));
                    continue;
                }
            }
            signals[slot] = leaf
                .block
                .evaluator()
                .output(&output.name.member, &values)
                .map_err(|error| at(context(), error))?;
        }

        let mut derivatives = vec![0.0; state.len()];
        for (index, leaf) in self.leaves.iter().enumerate() {
            if leaf.states.is_empty() {
                continue;
            }
            let inputs = collect_values(&leaf.inputs, &signals);
            let values = Evaluation {
                time,
                inputs: &inputs,
                state: &states[index],
            };
            for (name, &slot) in &leaf.states {
                derivatives[slot] =
                    leaf.block
                        .evaluator()
                        .derivative(name, &values)
                        .map_err(|error| {
                            at(format!("derivative {}", qualify(&leaf.path, name)), error)
                        })?;
            }
        }
        let signals = self
            .signal_slots
            .iter()
            .map(|(name, &slot)| (name.clone(), signals[slot]))
            .collect();
        Ok((
            Snapshot {
                signals,
                derivatives,
            },
            samples,
        ))
    }
}

struct Expansion<'a> {
    graph: &'a Graph,
    remaining: btree_map::Iter<'a, String, Instance>,
    instances: BTreeMap<String, Ports>,
    definition: Option<(&'a str, &'a Definition, &'a SubsystemBindings)>,
}

impl<'a> Expansion<'a> {
    fn new(
        graph: &'a Graph,
        definition: Option<(&'a str, &'a Definition, &'a SubsystemBindings)>,
    ) -> Self {
        Self {
            graph,
            remaining: graph.instances.iter(),
            instances: BTreeMap::new(),
            definition,
        }
    }
}

impl Compiler<'_> {
    fn expand_root(&mut self) -> Result<(), BlockError> {
        let mut pending = vec![Expansion::new(&self.document.root, None)];
        let mut path = Vec::new();
        let mut ancestry = BTreeSet::new();

        while let Some(frame) = pending.last_mut() {
            if let Some((id, instance)) = frame.remaining.next() {
                path.push(id.clone());
                let definition = &self.document.definitions[&instance.definition];
                if let DefinitionKind::Subsystem { graph, bindings } = &definition.kind {
                    if !ancestry.insert(instance.definition.as_str()) {
                        return Err(BlockError::new(format!(
                            "recursive subsystem definition {:?} at instance {path:?}",
                            instance.definition
                        )));
                    }
                    if !definition.parameters.is_empty() || !definition.initial_state.is_empty() {
                        return Err(BlockError::new(format!(
                            "subsystem instance {path:?} declares unsupported subsystem parameters or continuous state"
                        )));
                    }
                    pending.push(Expansion::new(
                        graph,
                        Some((&instance.definition, definition, bindings)),
                    ));
                } else {
                    let ports = self.expand_leaf(instance, definition, &path)?;
                    frame.instances.insert(id.clone(), ports);
                    path.pop();
                }
            } else {
                let frame = pending.pop().expect("current graph frame");
                self.connect_graph(frame.graph, &frame.instances);
                if let Some((id, definition, bindings)) = frame.definition {
                    let ports = self.expose_ports(definition, bindings, &frame.instances, &path);
                    let instance = path.pop().expect("subsystem instance path");
                    let parent = pending.last_mut().expect("parent graph frame");
                    parent.instances.insert(instance, ports);
                    ancestry.remove(id);
                }
            }
        }
        Ok(())
    }

    fn connect_graph(&mut self, graph: &Graph, instances: &BTreeMap<String, Ports>) {
        for connection in &graph.connections {
            let source = instances[&connection.source.instance].outputs[&connection.source.port];
            let targets =
                &instances[&connection.destination.instance].inputs[&connection.destination.port];
            for target in targets {
                self.diagram.leaves[target.leaf]
                    .inputs
                    .insert(target.name.clone(), source);
            }
        }
    }

    fn expose_ports(
        &mut self,
        definition: &Definition,
        bindings: &SubsystemBindings,
        children: &BTreeMap<String, Ports>,
        path: &[String],
    ) -> Ports {
        let mut ports = Ports::default();
        for input in &definition.inputs {
            let targets = bindings
                .inputs
                .get(input)
                .into_iter()
                .flatten()
                .flat_map(|target| &children[&target.instance].inputs[&target.port])
                .cloned()
                .collect();
            ports.inputs.insert(input.clone(), targets);
        }
        for (name, alias) in &bindings.outputs {
            let slot = children[&alias.instance].outputs[&alias.port];
            ports.outputs.insert(name.clone(), slot);
            self.diagram.signal_slots.insert(qualify(path, name), slot);
        }
        ports
    }

    fn expand_leaf(
        &mut self,
        instance: &Instance,
        definition: &Definition,
        path: &[String],
    ) -> Result<Ports, BlockError> {
        let block = match &definition.kind {
            DefinitionKind::Subsystem { .. } => unreachable!("compiler expands subsystem graphs"),
            DefinitionKind::BuiltIn { .. } => {
                let block = BuiltIn::resolve(self.document, instance)
                    .map_err(|error| at(format!("instance {path:?}"), error))?;
                Executable::BuiltIn(block)
            }
            DefinitionKind::Equation { .. } => {
                let equation = match self.equation_definitions.get(&instance.definition) {
                    Some(equation) => equation,
                    None => {
                        let equation =
                            CompiledEquation::compile(self.document, &instance.definition)
                                .map_err(|error| at(format!("instance {path:?}"), error))?;
                        self.equation_definitions
                            .entry(instance.definition.clone())
                            .or_insert(equation)
                    }
                };
                let block = equation
                    .instantiate(instance)
                    .map_err(|error| at(format!("instance {path:?}"), error))?;
                Executable::Equation(block)
            }
        };
        let leaf = self.diagram.leaves.len();
        let mut states = BTreeMap::new();
        for (name, &initial) in block.initial_state() {
            let slot = self.diagram.initial_state.len();
            self.diagram.initial_state.push(initial);
            self.diagram.state_slots.insert(qualify(path, name), slot);
            states.insert(name.clone(), slot);
        }
        self.diagram.leaves.push(Leaf {
            path: path.to_vec(),
            block,
            inputs: BTreeMap::new(),
            states,
        });
        let mut ports = Ports::default();
        for name in &definition.outputs {
            let qualified = qualify(path, name);
            let slot = self.diagram.outputs.len();
            self.diagram.signal_slots.insert(qualified.clone(), slot);
            self.diagram.outputs.push(Output {
                name: qualified,
                leaf,
                inputs: BTreeMap::new(),
            });
            ports.outputs.insert(name.clone(), slot);
        }
        for name in &definition.inputs {
            ports.inputs.insert(
                name.clone(),
                vec![LeafInput {
                    leaf,
                    name: name.clone(),
                }],
            );
        }
        Ok(ports)
    }
}

fn output_order(outputs: &[Output]) -> Result<Vec<usize>, BlockError> {
    let mut successors = vec![Vec::new(); outputs.len()];
    let mut indegree = Vec::with_capacity(outputs.len());
    let mut ready = BTreeSet::new();
    for (slot, output) in outputs.iter().enumerate() {
        indegree.push(output.inputs.len());
        if output.inputs.is_empty() {
            ready.insert(slot);
        }
        for &source in output.inputs.values() {
            successors[source].push(slot);
        }
    }
    let mut ordered = Vec::with_capacity(outputs.len());
    while let Some(slot) = ready.pop_first() {
        ordered.push(slot);
        for &dependent in &successors[slot] {
            indegree[dependent] -= 1;
            if indegree[dependent] == 0 {
                ready.insert(dependent);
            }
        }
    }
    if let Some(start) = indegree.iter().position(|&degree| degree != 0) {
        return Err(cycle_error(outputs, &indegree, start));
    }
    Ok(ordered)
}

fn cycle_error(outputs: &[Output], indegree: &[usize], mut slot: usize) -> BlockError {
    let mut current_path: Vec<usize> = Vec::new();
    let mut seen = BTreeMap::new();
    // Every remaining node depends on another remaining node.
    let cycle = loop {
        if let Some(first) = seen.insert(slot, current_path.len()) {
            break &current_path[first..];
        }
        current_path.push(slot);
        slot = outputs[slot]
            .inputs
            .values()
            .copied()
            .find(|&source| indegree[source] != 0)
            .expect("remaining output has a remaining dependency");
    };
    let path = cycle
        .iter()
        .rev()
        .chain(cycle.last())
        .map(|&member| outputs[member].name.to_string())
        .collect::<Vec<_>>()
        .join(" -> ");
    BlockError::new(format!("instantaneous output cycle: {path}"))
}

fn collect_values(slots: &BTreeMap<String, usize>, values: &[f64]) -> Values {
    slots
        .iter()
        .map(|(name, &slot)| (name.clone(), values[slot]))
        .collect()
}

fn qualify(path: &[String], name: &str) -> QualifiedName {
    QualifiedName {
        instance: path.to_vec(),
        member: name.into(),
    }
}

fn at(context: impl fmt::Display, error: BlockError) -> BlockError {
    BlockError::new(format!("{context}: {error}"))
}
