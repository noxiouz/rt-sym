//! Compilation and evaluation of connected blocks and subsystem instances.

use crate::blocks::{
    BlockError, BlockEvaluator, BuiltIn, DiagnosticPort, DiagramDiagnostic, Operation, PortSide,
    Values,
};
use crate::delay::{histories, DelayHistory, Sample, SamplePhase};
use crate::discrete::{Memory, Mode};
use crate::equations::{CompiledEquation, EquationInstance};
use crate::{
    Definition, DefinitionKind, DisabledMode, Document, Endpoint, Graph, Instance,
    SubsystemBindings,
};
use serde::Serialize;
use std::collections::{btree_map, BTreeMap, BTreeSet};
use std::fmt;
use std::num::NonZeroUsize;
use std::sync::Arc;

pub(crate) mod checkpoint;
mod disable;
pub(crate) mod events;
pub(crate) mod freeze;
mod parameters;
mod plan;
use freeze::{Activity, AllActive, ClockStep, FreezeOverlay};
use parameters::{ForwardedParameters, ParameterRegistry};
pub use parameters::{
    ParameterOwner, ParameterReading, ParameterSetting, ProjectVariableBlocker,
    ProjectVariableBlockerReason,
};
use plan::{Input, Plan, StagedHistory};

#[path = "standalone/export.rs"]
pub mod standalone;

/// An output port or continuous state on a qualified instance path.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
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

/// Qualified output and state names ordered as they appear in observations.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct SlotNames {
    pub signals: BTreeMap<Arc<QualifiedName>, usize>,
    pub states: BTreeMap<Arc<QualifiedName>, usize>,
}

/// A placement whose draft explicitly configures disabled behavior.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DisabledPlacement {
    pub path: Vec<String>,
    pub mode: DisabledMode,
}

#[derive(Debug)]
pub(crate) struct NumericSnapshot {
    pub signals: Vec<f64>,
    pub derivatives: Vec<f64>,
}

pub(crate) struct PreparedEndpoint {
    pub snapshot: NumericSnapshot,
    history: StagedHistory,
}

/// A deterministic evaluation order with independent per-instance sampled history.
#[derive(Debug)]
pub struct CompiledDiagram {
    plan: Plan,
    names: Arc<SlotNames>,
    initial_state: Vec<f64>,
    parameter_slots: BTreeMap<Vec<String>, ParameterGroup>,
    parameters: Vec<f64>,
    parameter_registry: ParameterRegistry,
    history: Vec<Option<Sample>>,
    control_history: Vec<Option<Memory>>,
    events: Option<Box<events::EventPlan>>,
    delay_history: Vec<DelayHistory>,
    delay_limit: Option<(f64, Arc<QualifiedName>)>,
    disabled_paths: Vec<DisabledPlacement>,
}

#[derive(Debug)]
struct ParameterGroup {
    leaf: usize,
    executable: bool,
    slots: BTreeMap<String, usize>,
    rule: ParameterRule,
}

#[derive(Debug, Clone, Copy)]
enum ParameterRule {
    Finite,
    Signs,
    Pid,
    Sine,
    Fixed(&'static str),
    OrderedLimits {
        operation: &'static str,
        lower: usize,
        upper: usize,
    },
}

#[derive(Debug)]
struct Leaf {
    path: Vec<String>,
    block: Option<Executable>,
    bypass: bool,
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

    fn transfer_function(&self) -> Option<&crate::transfer::TransferFunction> {
        match self {
            Self::BuiltIn(block) => block.transfer_function(),
            Self::Equation(_) => None,
        }
    }

    fn parameters(&self) -> &Values {
        match self {
            Self::BuiltIn(block) => block.resolved_operation().1,
            Self::Equation(block) => block.parameters(),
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
        self.require_declared_input(input, input, None)
    }

    fn require_declared_input(
        &self,
        input: &str,
        port: &str,
        lane: Option<NonZeroUsize>,
    ) -> Result<usize, BlockError> {
        self.inputs.get(input).copied().ok_or_else(|| {
            BlockError::new(format!(
                "unconnected required input {}",
                qualify(&self.path, input)
            ))
            .with_diagnostic(DiagramDiagnostic::MissingInput {
                target: DiagnosticPort {
                    path: self.path.clone(),
                    side: PortSide::Inputs,
                    port: port.to_owned(),
                    lane,
                },
            })
        })
    }
}

#[derive(Debug)]
struct RoutedDependency {
    input: String,
    physical_port: Option<String>,
    vector_lane: Option<NonZeroUsize>,
}

#[derive(Debug)]
struct Output {
    name: Arc<QualifiedName>,
    leaf: usize,
    inputs: BTreeMap<String, usize>,
    routing: Option<RoutedDependency>,
    physical_port: Option<String>,
    vector_lane: Option<NonZeroUsize>,
}

#[derive(Default)]
struct Ports {
    inputs: BTreeMap<String, InputPort>,
    outputs: BTreeMap<String, OutputPort>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Shape {
    Scalar,
    Vector(usize),
}

impl fmt::Display for Shape {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Scalar => f.write_str("scalar"),
            Self::Vector(width) => write!(f, "vector width {width}"),
        }
    }
}

#[derive(Default)]
struct InputPort {
    shape: Option<Shape>,
    targets: Vec<LeafInput>,
}

#[derive(Clone)]
enum OutputPort {
    Scalar(usize),
    Vector(Vec<usize>),
}

impl OutputPort {
    fn shape(&self) -> Shape {
        match self {
            Self::Scalar(_) => Shape::Scalar,
            Self::Vector(slots) => Shape::Vector(slots.len()),
        }
    }

    fn slots(&self) -> &[usize] {
        match self {
            Self::Scalar(slot) => std::slice::from_ref(slot),
            Self::Vector(slots) => slots,
        }
    }
}

#[derive(Clone)]
struct LeafInput {
    leaf: usize,
    name: String,
    lane: usize,
}

struct Compiler<'a> {
    document: &'a Document,
    parameter_registry: ParameterRegistry,
    equation_definitions: BTreeMap<String, CompiledEquation>,
    equation_variables: Option<Arc<Values>>,
    leaves: Vec<Leaf>,
    outputs: Vec<Output>,
    names: SlotNames,
    initial_state: Vec<f64>,
    disabled_paths: Vec<DisabledPlacement>,
}

impl CompiledDiagram {
    pub(crate) fn committed_controls(
        &self,
    ) -> impl Iterator<Item = (&QualifiedName, &'static str, Mode, Mode)> {
        self.plan
            .controls
            .iter()
            .enumerate()
            .map(|(index, control)| {
                let initial = control.rule.initial();
                let mode = self
                    .control_history
                    .get(index)
                    .copied()
                    .flatten()
                    .map_or(initial, Memory::mode);
                (&*control.name, control.rule.kind().name(), initial, mode)
            })
    }

    /// Validate and compile the model from the root graph.
    pub fn compile(document: &Document) -> Result<Self, BlockError> {
        document
            .validate()
            .map_err(|error| BlockError::new(error.to_string()))?;
        let mut compiler = Compiler {
            document,
            parameter_registry: ParameterRegistry::new(&document.project_variables),
            equation_definitions: BTreeMap::new(),
            equation_variables: (!document.project_variables.is_empty())
                .then(|| Arc::new(document.project_variables.clone())),
            leaves: Vec::new(),
            outputs: Vec::new(),
            names: SlotNames::default(),
            initial_state: Vec::new(),
            disabled_paths: Vec::new(),
        };
        compiler.expand_root()?;
        compiler.lower()
    }

    pub fn initial_state(&self) -> &[f64] {
        &self.initial_state
    }

    /// Number of stored values per compact output row, counting aliases only once.
    pub fn output_slot_count(&self) -> usize {
        self.plan.outputs.len()
    }

    pub fn state_slot(&self, name: &QualifiedName) -> Option<usize> {
        self.names.states.get(name).copied()
    }

    /// Explicitly disabled placements in the expanded root graph.
    /// Descendants of each path are inactive regardless of their own settings.
    pub fn disabled_paths(&self) -> &[DisabledPlacement] {
        &self.disabled_paths
    }

    fn require_enabled(&self, path: &[String]) -> Result<(), BlockError> {
        if let Some(disabled) = self
            .disabled_paths
            .iter()
            .find(|entry| path.starts_with(&entry.path))
        {
            return Err(BlockError::new(format!(
                "block {path:?} is disabled by placement {:?}",
                disabled.path
            )));
        }
        Ok(())
    }

    pub(crate) fn names(&self) -> &Arc<SlotNames> {
        &self.names
    }

    pub(crate) fn freeze_target(&self, path: &[String]) -> Result<Vec<usize>, BlockError> {
        self.require_enabled(path)?;
        let leaves: Vec<_> = self
            .parameter_slots
            .iter()
            .filter(|(candidate, group)| {
                !path.is_empty() && group.executable && candidate.starts_with(path)
            })
            .map(|(_, group)| group.leaf)
            .collect();
        if leaves.is_empty() {
            return Err(BlockError::new(format!(
                "no executable block or subsystem at {path:?}"
            )));
        }
        Ok(leaves)
    }

    pub(crate) fn new_freeze_overlay(&self) -> FreezeOverlay {
        FreezeOverlay::new(self.parameter_slots.len(), self.plan.outputs.len())
    }

    pub(crate) fn capture_held_outputs(
        &self,
        overlay: &mut FreezeOverlay,
        read: impl Fn(&QualifiedName, usize) -> f64,
    ) {
        for output in &self.plan.outputs {
            if (&*overlay).held(output.leaf) {
                overlay.hold_output(output.slot, read(&output.name, output.slot));
            }
        }
    }

    pub(crate) fn refresh_freeze(
        &mut self,
        time: f64,
        state: &[f64],
        overlay: &FreezeOverlay,
    ) -> Result<NumericSnapshot, BlockError> {
        self.refresh(time, state, overlay)
    }

    fn refresh(
        &mut self,
        time: f64,
        state: &[f64],
        activity: impl Activity,
    ) -> Result<NumericSnapshot, BlockError> {
        let (snapshot, staged) =
            self.evaluate_with_activity(time, state, false, SamplePhase::Refresh, activity)?;
        if !staged.controls.is_empty() {
            self.control_history = staged.controls;
        }
        Ok(snapshot)
    }

    pub(crate) fn frozen_step(
        &self,
        overlay: &FreezeOverlay,
        start: f64,
        end: f64,
        requested: f64,
    ) -> Result<ClockStep, BlockError> {
        overlay
            .step(start, end, requested)
            .map_err(|(leaf, error)| {
                let (path, _) = self
                    .parameter_slots
                    .iter()
                    .find(|(_, group)| group.leaf == leaf)
                    .expect("clock has a qualified leaf");
                at(format_args!("local clock of {path:?}"), error)
            })
    }

    pub(crate) fn state_widths(&self, overlay: &FreezeOverlay, step: &ClockStep) -> Vec<f64> {
        let mut widths = vec![0.0; self.initial_state.len()];
        for derivative in &self.plan.derivatives {
            widths[derivative.slot] = step.width(overlay, derivative.leaf);
        }
        widths
    }

    pub(crate) fn global_state_widths(&self, elapsed: f64) -> Vec<f64> {
        let mut widths = vec![0.0; self.initial_state.len()];
        for derivative in &self.plan.derivatives {
            widths[derivative.slot] = elapsed;
        }
        widths
    }

    pub(crate) fn adaptive_delay_cap(&self, overlay: Option<&FreezeOverlay>) -> f64 {
        if let Some(overlay) = overlay {
            self.plan
                .delays
                .iter()
                .filter(|capture| !overlay.held(capture.leaf))
                .map(|capture| self.parameters[capture.delay])
                .fold(f64::INFINITY, f64::min)
        } else {
            self.delay_limit
                .as_ref()
                .map_or(f64::INFINITY, |(delay, _)| *delay)
        }
    }

    pub(crate) fn restore_held_states(
        &self,
        overlay: &FreezeOverlay,
        prior: &[f64],
        candidate: &mut [f64],
    ) {
        for derivative in &self.plan.derivatives {
            if overlay.held(derivative.leaf) {
                candidate[derivative.slot] = prior[derivative.slot];
            }
        }
    }

    pub(crate) fn restore_dormant_states(&self, prior: &[f64], candidate: &mut [f64]) {
        for &slot in &self.plan.dormant_states {
            candidate[slot] = prior[slot];
        }
    }

    /// Preview the output at the supplied timestamp without changing sampled history.
    /// A later timestamp previews the next Unit Delay output.
    pub fn evaluate(&self, time: f64, state: &[f64]) -> Result<Snapshot, BlockError> {
        let (snapshot, _) = self.evaluate_numeric(time, state, false, SamplePhase::Endpoint)?;
        Ok(self.named_snapshot(snapshot))
    }

    /// Commit all sampled history after the entire candidate succeeds.
    pub fn accept_sample(&mut self, time: f64, state: &[f64]) -> Result<Snapshot, BlockError> {
        let snapshot = self.commit(time, state, false)?;
        Ok(self.named_snapshot(snapshot))
    }

    /// Seed sampled history from scratch, retaining old history on evaluation failure.
    /// The caller supplies the desired initial continuous state.
    pub fn restart(&mut self, time: f64, state: &[f64]) -> Result<Snapshot, BlockError> {
        let snapshot = self.commit(time, state, true)?;
        Ok(self.named_snapshot(snapshot))
    }

    pub(crate) fn named_snapshot(&self, snapshot: NumericSnapshot) -> Snapshot {
        Snapshot {
            signals: self
                .names
                .signals
                .iter()
                .map(|(name, &slot)| (name.as_ref().clone(), snapshot.signals[slot]))
                .collect(),
            derivatives: snapshot.derivatives,
        }
    }

    pub(crate) fn derivatives(&self, time: f64, state: &[f64]) -> Result<Vec<f64>, BlockError> {
        let (snapshot, _) = self.evaluate_numeric(time, state, false, SamplePhase::Trial)?;
        Ok(snapshot.derivatives)
    }

    pub(crate) fn clocked_derivatives(
        &self,
        time: f64,
        state: &[f64],
        activity: impl Activity,
    ) -> Result<Vec<f64>, BlockError> {
        let (snapshot, _) =
            self.evaluate_with_activity(time, state, false, SamplePhase::Trial, activity)?;
        Ok(snapshot.derivatives)
    }

    pub(crate) fn check_delay_step(&self, requested: f64) -> Result<(), BlockError> {
        if let Some((delay, name)) = &self.delay_limit {
            if requested > *delay {
                return Err(BlockError::new(format!(
                    "output {name}: transport_delay delay {delay} is smaller than the requested step {requested}"
                )));
            }
        }
        Ok(())
    }

    pub(crate) fn check_sample_start(&self, time: f64) -> Result<(), BlockError> {
        // Without a freeze overlay, all sampled histories share the same boundary.
        let (name, accepted, operation) = if let Some((_, name)) = &self.delay_limit {
            (
                name,
                self.delay_history
                    .first()
                    .and_then(DelayHistory::latest_time),
                "transport delay",
            )
        } else if let Some(capture) = self.plan.units.first() {
            (
                &capture.name,
                self.history[capture.history].map(|sample| sample.time),
                "unit delay",
            )
        } else if let Some(capture) = self.plan.controls.first() {
            (
                &capture.name,
                self.control_history
                    .first()
                    .copied()
                    .flatten()
                    .map(|sample| sample.time),
                "sampled control",
            )
        } else {
            return Ok(());
        };
        require_sample_start(name, accepted, operation, time)
    }

    pub(crate) fn check_local_sample_starts(
        &self,
        global: f64,
        overlay: &FreezeOverlay,
    ) -> Result<(), BlockError> {
        for (capture, history) in self.plan.delays.iter().zip(&self.delay_history) {
            require_sample_start(
                &capture.name,
                history.latest_time(),
                "transport delay",
                overlay.time(capture.leaf, global),
            )?;
        }
        for capture in &self.plan.units {
            require_sample_start(
                &capture.name,
                self.history[capture.history].map(|sample| sample.time),
                "unit delay",
                overlay.time(capture.leaf, global),
            )?;
        }
        for (index, capture) in self.plan.controls.iter().enumerate() {
            require_sample_start(
                &capture.name,
                self.control_history
                    .get(index)
                    .copied()
                    .flatten()
                    .map(|sample| sample.time),
                "sampled control",
                overlay.time(capture.leaf, global),
            )?;
        }
        Ok(())
    }

    pub(crate) fn commit(
        &mut self,
        time: f64,
        state: &[f64],
        restart: bool,
    ) -> Result<NumericSnapshot, BlockError> {
        self.commit_with_activity(time, state, restart, AllActive)
    }

    pub(crate) fn commit_with_activity(
        &mut self,
        time: f64,
        state: &[f64],
        restart: bool,
        activity: impl Activity,
    ) -> Result<NumericSnapshot, BlockError> {
        let prepared = self.prepare_endpoint(time, state, restart, activity)?;
        self.accept_endpoint(time, restart, activity, prepared)
    }

    pub(crate) fn prepare_endpoint(
        &self,
        time: f64,
        state: &[f64],
        restart: bool,
        activity: impl Activity,
    ) -> Result<PreparedEndpoint, BlockError> {
        let (snapshot, history) =
            self.evaluate_with_activity(time, state, restart, SamplePhase::Endpoint, activity)?;
        Ok(PreparedEndpoint { snapshot, history })
    }

    pub(crate) fn accept_endpoint(
        &mut self,
        time: f64,
        restart: bool,
        activity: impl Activity,
        prepared: PreparedEndpoint,
    ) -> Result<NumericSnapshot, BlockError> {
        let PreparedEndpoint { snapshot, history } = prepared;
        if !self.plan.delays.is_empty() {
            if restart || self.delay_history.is_empty() {
                let mut fresh = histories(self.plan.delays.len())
                    .map_err(|error| BlockError::new(error.to_string()).terminal_trial())?;
                self.plan.accept_delays(
                    &mut fresh,
                    time,
                    &self.parameters,
                    &snapshot.signals,
                    activity,
                )?;
                self.delay_history = fresh;
            } else {
                self.plan.accept_delays(
                    &mut self.delay_history,
                    time,
                    &self.parameters,
                    &snapshot.signals,
                    activity,
                )?;
            }
        }
        self.history = history.samples;
        if !history.controls.is_empty() {
            self.control_history = history.controls;
        }
        Ok(snapshot)
    }

    fn evaluate_numeric(
        &self,
        time: f64,
        state: &[f64],
        restart: bool,
        phase: SamplePhase,
    ) -> Result<(NumericSnapshot, StagedHistory), BlockError> {
        self.evaluate_with_activity(time, state, restart, phase, AllActive)
    }

    fn evaluate_with_activity(
        &self,
        time: f64,
        state: &[f64],
        restart: bool,
        phase: SamplePhase,
        activity: impl Activity,
    ) -> Result<(NumericSnapshot, StagedHistory), BlockError> {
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
        if state.iter().any(|value| !value.is_finite()) {
            let (name, _) = self
                .names
                .states
                .iter()
                .find(|(_, slot)| !state[**slot].is_finite())
                .expect("all continuous state slots have a name");
            return Err(BlockError::new(format!(
                "non-finite continuous state {name}"
            )));
        }
        self.plan.evaluate(
            Input {
                time,
                state,
                parameters: &self.parameters,
                previous: (!restart).then_some(self.history.as_slice()),
                controls: if restart { &[] } else { &self.control_history },
                delays: if restart { &[] } else { &self.delay_history },
                phase,
            },
            activity,
            self.event_mode(),
        )
    }
}

fn require_sample_start(
    name: &QualifiedName,
    accepted: Option<f64>,
    operation: &str,
    time: f64,
) -> Result<(), BlockError> {
    let boundary = if operation == "sampled control" {
        "sampled control"
    } else {
        "delay"
    };
    match accepted {
        Some(accepted) if accepted == time => Ok(()),
        Some(accepted) => Err(BlockError::new(format!(
            "output {name}: step start {time} must equal the last accepted {boundary} time {accepted}"
        ))),
        None => Err(BlockError::new(format!(
            "output {name}: initialize {operation} with restart or sample acceptance before advancing"
        ))),
    }
}

struct Expansion<'a> {
    graph: &'a Graph,
    remaining: btree_map::Iter<'a, String, Instance>,
    instances: BTreeMap<String, Ports>,
    definition: Option<(&'a str, &'a Definition, &'a SubsystemBindings)>,
    disabled: Option<DisabledMode>,
    inherited: bool,
    forwarded: ForwardedParameters,
}

impl<'a> Expansion<'a> {
    fn new(
        graph: &'a Graph,
        definition: Option<(&'a str, &'a Definition, &'a SubsystemBindings)>,
        disabled: Option<DisabledMode>,
        inherited: bool,
        forwarded: ForwardedParameters,
    ) -> Self {
        Self {
            graph,
            remaining: graph.instances.iter(),
            instances: BTreeMap::new(),
            definition,
            disabled,
            inherited,
            forwarded,
        }
    }
}

impl Compiler<'_> {
    fn lower(mut self) -> Result<CompiledDiagram, BlockError> {
        for output in &mut self.outputs {
            let leaf = &self.leaves[output.leaf];
            let bind = |input: &String| -> Result<(), BlockError> {
                output
                    .inputs
                    .insert(input.clone(), leaf.require_input(input)?);
                Ok(())
            };
            if let Some(route) = &output.routing {
                let declared = if route.vector_lane.is_some() {
                    route.physical_port.as_deref().unwrap_or("u")
                } else {
                    &route.input
                };
                let slot =
                    leaf.require_declared_input(&route.input, declared, route.vector_lane)?;
                output.inputs.insert(route.input.clone(), slot);
            } else if let Some(block) = &leaf.block {
                block
                    .evaluator()
                    .output_inputs(&output.name.member)?
                    .iter()
                    .try_for_each(bind)?;
            }
        }
        let mut parameters = Vec::new();
        let mut groups = BTreeMap::new();
        for (index, leaf) in self.leaves.iter().enumerate() {
            let Some(block) = &leaf.block else {
                groups.insert(
                    leaf.path.clone(),
                    ParameterGroup {
                        leaf: index,
                        executable: leaf.bypass,
                        slots: BTreeMap::new(),
                        rule: ParameterRule::Finite,
                    },
                );
                continue;
            };
            for state in leaf.states.keys() {
                block.validate_derivative_inputs(leaf, state)?;
            }
            let slots: BTreeMap<_, _> = block
                .parameters()
                .iter()
                .map(|(name, &value)| {
                    let slot = parameters.len();
                    parameters.push(value);
                    (name.clone(), slot)
                })
                .collect();
            let rule = match block {
                Executable::BuiltIn(block) => match block.resolved_operation().0 {
                    Operation::SignedSum => ParameterRule::Signs,
                    Operation::TransportDelay => ParameterRule::Fixed("transport_delay"),
                    Operation::UnitDelay => ParameterRule::Fixed("unit_delay"),
                    Operation::TransferFunction => ParameterRule::Fixed("transfer_function"),
                    Operation::SampledSignal => ParameterRule::Fixed("sampled_signal"),
                    Operation::Comparison => ParameterRule::Fixed("comparison"),
                    Operation::Discrete(kind) => ParameterRule::Fixed(kind.name()),
                    Operation::Pid => ParameterRule::Pid,
                    Operation::Sine => ParameterRule::Sine,
                    operation => match operation.ordered_limits_name() {
                        Some(operation) => ParameterRule::OrderedLimits {
                            operation,
                            lower: slots["lower"],
                            upper: slots["upper"],
                        },
                        None => ParameterRule::Finite,
                    },
                },
                Executable::Equation(_) => ParameterRule::Finite,
            };
            let executable = !matches!(block, Executable::BuiltIn(block)
                if matches!(block.resolved_operation().0, Operation::Scope));
            groups.insert(
                leaf.path.clone(),
                ParameterGroup {
                    leaf: index,
                    executable,
                    slots,
                    rule,
                },
            );
        }
        let order = output_order(&self.outputs)?;
        let plan = Plan::lower(&self.leaves, &self.outputs, order, &self.names, &groups)?;
        let history = vec![None; plan.history_count];
        let delay_limit = plan
            .delays
            .iter()
            .min_by(|a, b| parameters[a.delay].total_cmp(&parameters[b.delay]))
            .map(|capture| (parameters[capture.delay], Arc::clone(&capture.name)));
        self.parameter_registry.bind_slots(&groups);
        Ok(CompiledDiagram {
            plan,
            names: Arc::new(self.names),
            initial_state: self.initial_state,
            parameter_slots: groups,
            parameter_registry: self.parameter_registry,
            parameters,
            history,
            control_history: Vec::new(),
            events: None,
            delay_history: Vec::new(),
            delay_limit,
            disabled_paths: self.disabled_paths,
        })
    }

    fn expand_root(&mut self) -> Result<(), BlockError> {
        let mut pending = vec![Expansion::new(
            &self.document.root,
            None,
            None,
            false,
            BTreeMap::new(),
        )];
        let mut path = Vec::new();
        let mut ancestry = BTreeSet::new();

        while let Some(frame) = pending.last_mut() {
            if let Some((id, instance)) = frame.remaining.next() {
                path.push(id.clone());
                let definition = &self.document.definitions[&instance.definition];
                let inherited = frame.inherited || frame.disabled.is_some();
                let dormant = inherited || instance.disabled.is_some();
                let upstream = frame.forwarded.remove(id).unwrap_or_default();
                if let Some(mode) = instance.disabled {
                    self.disabled_paths.push(DisabledPlacement {
                        path: path.clone(),
                        mode,
                    });
                }
                if let DefinitionKind::Subsystem { graph, bindings } = &definition.kind {
                    if !ancestry.insert(instance.definition.as_str()) {
                        return Err(BlockError::new(format!(
                            "recursive subsystem definition {:?} at instance {path:?}",
                            instance.definition
                        )));
                    }
                    if !definition.initial_state.is_empty() {
                        return Err(BlockError::new(format!(
                            "subsystem instance {path:?} declares unsupported subsystem continuous state"
                        )));
                    }
                    let forwarded = self
                        .parameter_registry
                        .forward(&path, instance, definition, bindings, upstream, !dormant);
                    pending.push(Expansion::new(
                        graph,
                        Some((&instance.definition, definition, bindings)),
                        instance.disabled,
                        inherited,
                        forwarded,
                    ));
                } else {
                    let leaf = self.leaves.len();
                    let resolved = self
                        .parameter_registry
                        .resolve_leaf(&path, instance, upstream, !dormant);
                    let ports = self.expand_leaf(&resolved, definition, &path, dormant)?;
                    let ports = if let Some(mode) = instance.disabled {
                        self.configure_disabled(mode, &path, ports, (!inherited).then_some(leaf))?
                    } else {
                        ports
                    };
                    frame.instances.insert(id.clone(), ports);
                    path.pop();
                }
            } else {
                let frame = pending.pop().expect("current graph frame");
                self.connect_graph(frame.graph, &frame.instances, &path)?;
                if let Some((id, definition, bindings)) = frame.definition {
                    let boundary = (frame.disabled.is_some() && !frame.inherited)
                        .then(|| self.disabled_boundary(&path));
                    let ports =
                        self.expose_ports(definition, bindings, &frame.instances, &path, boundary)?;
                    let ports = if let Some(mode) = frame.disabled {
                        self.configure_disabled(mode, &path, ports, boundary)?
                    } else {
                        ports
                    };
                    let instance = path.pop().expect("subsystem instance path");
                    let parent = pending.last_mut().expect("parent graph frame");
                    parent.instances.insert(instance, ports);
                    ancestry.remove(id);
                }
            }
        }
        Ok(())
    }

    fn connect_graph(
        &mut self,
        graph: &Graph,
        instances: &BTreeMap<String, Ports>,
        path: &[String],
    ) -> Result<(), BlockError> {
        for connection in &graph.connections {
            let source = &instances[&connection.source.instance].outputs[&connection.source.port];
            let input =
                &instances[&connection.destination.instance].inputs[&connection.destination.port];
            if let Some(expected) = input.shape {
                if source.shape() != expected {
                    return Err(BlockError::new(format!(
                        "cannot connect output {} ({}) to input {} ({expected})",
                        child_port(path, &connection.source),
                        source.shape(),
                        child_port(path, &connection.destination),
                    )));
                }
            }
            for target in &input.targets {
                self.leaves[target.leaf]
                    .inputs
                    .insert(target.name.clone(), source.slots()[target.lane]);
            }
        }
        Ok(())
    }

    fn expose_ports(
        &mut self,
        definition: &Definition,
        bindings: &SubsystemBindings,
        children: &BTreeMap<String, Ports>,
        path: &[String],
        boundary: Option<usize>,
    ) -> Result<Ports, BlockError> {
        let mut ports = Ports::default();
        for name in &definition.inputs {
            let mut port = InputPort::default();
            let mut established = None;
            for endpoint in bindings.inputs.get(name).into_iter().flatten() {
                let target = &children[&endpoint.instance].inputs[&endpoint.port];
                if let Some(shape) = target.shape {
                    if let Some((expected, first)) = established {
                        if expected != shape {
                            return Err(BlockError::new(format!(
                                "exposed input {} has conflicting binding targets {} ({expected}) and {} ({shape})",
                                qualify(path, name), child_port(path, first), child_port(path, endpoint)
                            )));
                        }
                    } else {
                        established = Some((shape, endpoint));
                    }
                }
                port.targets.extend(target.targets.iter().cloned());
            }
            port.shape = established.map(|(shape, _)| shape);
            ports.inputs.insert(name.clone(), port);
        }
        for (name, alias) in &bindings.outputs {
            let port = &children[&alias.instance].outputs[&alias.port];
            if let Some(leaf) = boundary {
                ports.outputs.insert(
                    name.clone(),
                    self.boundary_outputs(leaf, path, name, port.shape())?,
                );
                continue;
            }
            match port {
                OutputPort::Scalar(slot) => {
                    self.register_signal(qualify(path, name), *slot)?;
                }
                OutputPort::Vector(slots) => {
                    for (index, &slot) in slots.iter().enumerate() {
                        self.register_signal(qualify(path, &lane_name(name, index)), slot)?;
                    }
                }
            }
            ports.outputs.insert(name.clone(), port.clone());
        }
        Ok(ports)
    }

    fn expand_leaf(
        &mut self,
        instance: &Instance,
        definition: &Definition,
        path: &[String],
        dormant: bool,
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
                        let equation = CompiledEquation::compile_with_variables(
                            self.document,
                            &instance.definition,
                            self.equation_variables.clone(),
                        )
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
        let leaf = self.leaves.len();
        let operation = match &block {
            Executable::BuiltIn(block) => Some(block.resolved_operation().0),
            Executable::Equation(_) => None,
        };
        if instance.disabled.is_some() && matches!(operation, Some(Operation::Scope)) {
            return Err(BlockError::new(format!(
                "Scope at {path:?} cannot be disabled directly"
            )));
        }
        let mut states = BTreeMap::new();
        let initial_state = block.initial_state();
        let add_state = |name: &String| {
            let slot = self.initial_state.len();
            self.initial_state.push(initial_state[name]);
            self.names
                .states
                .insert(Arc::new(qualify(path, name)), slot);
            states.insert(name.clone(), slot);
        };
        match block.transfer_function() {
            Some(transfer) => transfer.states.iter().for_each(add_state),
            None => initial_state.keys().for_each(add_state),
        }
        self.leaves.push(Leaf {
            path: path.to_vec(),
            block: (!dormant).then_some(block),
            bypass: false,
            inputs: BTreeMap::new(),
            states,
        });
        let mut ports = Ports::default();
        let demux_lanes = matches!(operation, Some(Operation::Demux)).then(|| {
            (1..=definition.outputs.len())
                .map(|lane| (format!("y{lane}"), NonZeroUsize::new(lane).unwrap()))
                .collect::<BTreeMap<_, _>>()
        });
        for name in &definition.outputs {
            let port = if matches!(operation, Some(Operation::Mux)) {
                let slots = (0..definition.inputs.len())
                    .map(|index| {
                        self.add_output(
                            leaf,
                            qualify(path, &lane_name(name, index)),
                            (!dormant).then(|| RoutedDependency {
                                input: format!("u{}", index + 1),
                                physical_port: None,
                                vector_lane: None,
                            }),
                            NonZeroUsize::new(index + 1),
                        )
                    })
                    .collect::<Result<_, _>>()?;
                OutputPort::Vector(slots)
            } else {
                let route = demux_lanes.as_ref().filter(|_| !dormant).map(|lanes| {
                    let lane = lanes[name];
                    RoutedDependency {
                        input: format!("u[{lane}]"),
                        physical_port: None,
                        vector_lane: Some(lane),
                    }
                });
                OutputPort::Scalar(self.add_output(leaf, qualify(path, name), route, None)?)
            };
            ports.outputs.insert(name.clone(), port);
        }
        for name in &definition.inputs {
            let port = match operation {
                Some(Operation::Scope) => InputPort::default(),
                Some(Operation::Demux) => InputPort {
                    shape: Some(Shape::Vector(definition.outputs.len())),
                    targets: (0..definition.outputs.len())
                        .map(|lane| LeafInput {
                            leaf,
                            name: lane_name(name, lane),
                            lane,
                        })
                        .collect(),
                },
                _ => InputPort {
                    shape: Some(Shape::Scalar),
                    targets: vec![LeafInput {
                        leaf,
                        name: name.clone(),
                        lane: 0,
                    }],
                },
            };
            ports.inputs.insert(name.clone(), port);
        }
        Ok(ports)
    }

    fn add_output(
        &mut self,
        leaf: usize,
        name: QualifiedName,
        routing: Option<RoutedDependency>,
        vector_lane: Option<NonZeroUsize>,
    ) -> Result<usize, BlockError> {
        let slot = self.outputs.len();
        let name = self.register_signal(name, slot)?;
        self.outputs.push(Output {
            name,
            leaf,
            inputs: BTreeMap::new(),
            routing,
            physical_port: None,
            vector_lane,
        });
        Ok(slot)
    }

    fn register_signal(
        &mut self,
        name: QualifiedName,
        slot: usize,
    ) -> Result<Arc<QualifiedName>, BlockError> {
        let name = Arc::new(name);
        if self.names.signals.insert(Arc::clone(&name), slot).is_some() {
            return Err(BlockError::new(format!("output name collision at {name}")));
        }
        Ok(name)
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
    let targets = cycle
        .iter()
        .rev()
        .map(|&member| {
            let output = &outputs[member];
            DiagnosticPort {
                path: output.name.instance.clone(),
                side: PortSide::Outputs,
                port: if let Some(port) = &output.physical_port {
                    port.clone()
                } else if output.vector_lane.is_some() {
                    "y".to_owned()
                } else {
                    output.name.member.clone()
                },
                lane: output.vector_lane,
            }
        })
        .collect();
    BlockError::new(format!("instantaneous output cycle: {path}"))
        .with_diagnostic(DiagramDiagnostic::InstantaneousCycle { targets })
}

fn qualify(path: &[String], name: &str) -> QualifiedName {
    QualifiedName {
        instance: path.to_vec(),
        member: name.into(),
    }
}

fn child_port(path: &[String], endpoint: &Endpoint) -> QualifiedName {
    let mut instance = path.to_vec();
    instance.push(endpoint.instance.clone());
    QualifiedName {
        instance,
        member: endpoint.port.clone(),
    }
}

fn lane_name(port: &str, index: usize) -> String {
    format!("{port}[{}]", index + 1)
}

fn at(context: impl fmt::Display, error: BlockError) -> BlockError {
    error.in_context(context)
}
