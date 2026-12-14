//! Scalar block evaluation for the pilot.

use crate::delay::{DelayHistory, Sample, SamplePhase};
use crate::diagram::QualifiedName;
use crate::discrete::{Kind as ControlKind, Memory, Rule};
use crate::logic::{self, BinaryGate, Relation};
use crate::pid;
use crate::project_variables::resolved_overrides;
use crate::sampled_signal::{self, Table};
use crate::sine;
use crate::transfer::{evaluate_terms, TransferFunction};
use crate::{validate_values, Definition, DefinitionKind, Document, Instance};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::num::NonZeroUsize;
use std::sync::Arc;

pub type Values = BTreeMap<String, f64>;

/// Values supplied by the caller at one evaluation time.
pub struct Evaluation<'a> {
    pub time: f64,
    pub inputs: &'a Values,
    pub state: &'a Values,
}

/// Named evaluations and same-time output dependencies for an executable block.
pub trait BlockEvaluator {
    fn output_inputs(&self, output: &str) -> Result<&BTreeSet<String>, BlockError>;

    fn output(&self, output: &str, values: &Evaluation<'_>) -> Result<f64, BlockError>;

    fn derivative(&self, state: &str, values: &Evaluation<'_>) -> Result<f64, BlockError>;
}

/// The block port identified by a diagram compilation failure.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct DiagnosticPort {
    pub path: Vec<String>,
    pub side: PortSide,
    pub port: String,
    /// The physical vector port's one-based lane, if applicable.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lane: Option<NonZeroUsize>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PortSide {
    Inputs,
    Outputs,
}

/// Diagram compiler detail with exact paths and declared ports.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DiagramDiagnostic {
    MissingInput { target: DiagnosticPort },
    InstantaneousCycle { targets: Vec<DiagnosticPort> },
}

#[derive(Debug)]
pub struct BlockError {
    message: Box<str>,
    detail: Option<Box<ErrorDetail>>,
    terminal_trial: bool,
}

#[derive(Debug, Default)]
struct ErrorDetail {
    diagnostic: Option<DiagramDiagnostic>,
    attempted_time: Option<f64>,
    affected: Option<(Arc<QualifiedName>, bool)>,
}

impl BlockError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into().into_boxed_str(),
            detail: None,
            terminal_trial: false,
        }
    }

    pub fn diagnostic(&self) -> Option<&DiagramDiagnostic> {
        self.detail.as_ref()?.diagnostic.as_ref()
    }

    pub(crate) fn terminal_trial(mut self) -> Self {
        self.terminal_trial = true;
        self
    }

    pub(crate) fn may_retry_trial(&self) -> bool {
        !self.terminal_trial
    }

    pub(crate) fn with_diagnostic(mut self, diagnostic: DiagramDiagnostic) -> Self {
        self.detail.get_or_insert_with(Default::default).diagnostic = Some(diagnostic);
        self
    }

    /// The global candidate endpoint when an integration failure identifies one.
    pub fn attempted_time(&self) -> Option<f64> {
        self.detail.as_ref()?.attempted_time
    }

    /// The exact affected member and whether it is an output of the placement.
    pub fn affected_member(&self) -> Option<(&QualifiedName, bool)> {
        let (name, output) = self.detail.as_ref()?.affected.as_ref()?;
        Some((name, *output))
    }

    pub(crate) fn with_attempted_time(mut self, time: f64) -> Self {
        debug_assert!(time.is_finite());
        self.detail
            .get_or_insert_with(Default::default)
            .attempted_time
            .get_or_insert(time);
        self
    }

    pub(crate) fn with_member(mut self, name: Arc<QualifiedName>, output: bool) -> Self {
        self.detail
            .get_or_insert_with(Default::default)
            .affected
            .get_or_insert((name, output));
        self
    }

    pub(crate) fn in_context(mut self, context: impl fmt::Display) -> Self {
        self.message = format!("{context}: {}", self.message).into_boxed_str();
        self
    }
}

impl fmt::Display for BlockError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for BlockError {}

/// One resolved instance of a pilot built-in block.
#[derive(Debug)]
pub struct BuiltIn {
    operation: Operation,
    parameters: Values,
    initial_state: Values,
    output_inputs: BTreeSet<String>,
    history: BlockHistory,
    delay_history: DelayHistory,
    transfer: Option<Box<TransferFunction>>,
    sampled_signal: Option<Arc<Table>>,
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum Operation {
    Constant,
    Step,
    Sine,
    SampledSignal,
    SignedSum,
    Gain,
    Saturation,
    DeadZone,
    TransportDelay,
    UnitDelay,
    TransferFunction,
    Pid,
    Mux,
    Demux,
    Integrator,
    Differentiator,
    LogicBinary(BinaryGate),
    LogicNot,
    Comparison,
    Switch,
    Discrete(ControlKind),
    Scope,
}

#[derive(Clone, Copy, Debug)]
enum BlockHistory {
    Empty,
    Input(Sample),
    Control(Memory),
}

impl BlockHistory {
    fn input(self) -> Option<Sample> {
        match self {
            Self::Input(sample) => Some(sample),
            _ => None,
        }
    }

    fn control(self) -> Option<Memory> {
        match self {
            Self::Control(memory) => Some(memory),
            _ => None,
        }
    }
}

impl BuiltIn {
    pub(crate) fn resolved_operation(&self) -> (Operation, &Values) {
        (self.operation, &self.parameters)
    }

    pub(crate) fn transfer_function(&self) -> Option<&TransferFunction> {
        self.transfer.as_deref()
    }

    pub(crate) fn sampled_signal(&self) -> Option<&Arc<Table>> {
        self.sampled_signal.as_ref()
    }

    pub(crate) fn comparison_relation(&self) -> Relation {
        Relation::from_code(self.parameters["relation"]).expect("validated comparison relation")
    }

    pub(crate) fn control_rule(&self, kind: ControlKind) -> Rule {
        control_rule(kind, &self.parameters).expect("validated sampled control")
    }

    /// Resolve the instance's definition and apply its overrides.
    pub fn resolve(document: &Document, instance: &Instance) -> Result<Self, BlockError> {
        let definition = document
            .definitions
            .get(&instance.definition)
            .ok_or_else(|| error(format_args!("unknown definition {:?}", instance.definition)))?;
        let DefinitionKind::BuiltIn { operation } = &definition.kind else {
            return Err(error(format_args!(
                "definition {:?} is not built-in",
                instance.definition
            )));
        };
        let kind = match operation.as_str() {
            "constant" => Operation::Constant,
            "step" => Operation::Step,
            "sine" => Operation::Sine,
            "sampled_signal" => Operation::SampledSignal,
            "signed_sum" => Operation::SignedSum,
            "gain" => Operation::Gain,
            "saturation" => Operation::Saturation,
            "dead_zone" => Operation::DeadZone,
            "transport_delay" => Operation::TransportDelay,
            "unit_delay" => Operation::UnitDelay,
            "transfer_function" => Operation::TransferFunction,
            "pid" => Operation::Pid,
            "mux" => Operation::Mux,
            "demux" => Operation::Demux,
            "integrator" => Operation::Integrator,
            "differentiator" => Operation::Differentiator,
            "logic_and" => Operation::LogicBinary(BinaryGate::And),
            "logic_or" => Operation::LogicBinary(BinaryGate::Or),
            "logic_not" => Operation::LogicNot,
            "comparison" => Operation::Comparison,
            "switch" => Operation::Switch,
            "hysteresis_relay" => Operation::Discrete(ControlKind::Relay),
            "sr_latch" => Operation::Discrete(ControlKind::Latch),
            "on_delay_timer" => Operation::Discrete(ControlKind::Timer),
            "scope" => Operation::Scope,
            _ => {
                return Err(error(format_args!(
                    "unsupported built-in operation {operation:?}"
                )))
            }
        };
        kind.validate_declarations(operation, definition)?;

        let overrides =
            resolved_overrides(operation, &document.project_variables, instance).map_err(error)?;

        let parameters =
            resolve_values(operation, "parameter", &definition.parameters, &overrides)?;
        let initial_state = resolve_values(
            operation,
            "initial state",
            &definition.initial_state,
            &instance.initial_state,
        )?;
        let transfer = if matches!(kind, Operation::TransferFunction) {
            let defaults = TransferFunction::realize(&definition.parameters).map_err(|error| {
                BlockError::new(format!("default transfer_function coefficients: {error}"))
            })?;
            defaults.check_states(&definition.initial_state)?;
            Some(Box::new(if overrides.is_empty() {
                defaults
            } else {
                TransferFunction::realize(&parameters).map_err(|error| {
                    BlockError::new(format!("effective transfer_function coefficients: {error}"))
                })?
            }))
        } else {
            None
        };
        let sampled_signal = if matches!(kind, Operation::SampledSignal) {
            let defaults = Table::resolve(&definition.parameters)
                .map_err(|error| BlockError::new(format!("default {error}")))?;
            Some(Arc::new(if overrides.is_empty() {
                defaults
            } else {
                Table::resolve(&parameters)
                    .map_err(|error| BlockError::new(format!("effective {error}")))?
            }))
        } else {
            None
        };
        match kind {
            Operation::SignedSum => {
                validate_signs(&definition.parameters)?;
                validate_signs(&parameters)?;
            }
            Operation::Saturation | Operation::DeadZone => {
                validate_ordered_limits(
                    operation,
                    definition.parameters["lower"],
                    definition.parameters["upper"],
                )
                .map_err(|error| error_with_limits_context("default", error))?;
                validate_ordered_limits(operation, parameters["lower"], parameters["upper"])
                    .map_err(|error| error_with_limits_context("effective", error))?;
            }
            Operation::TransportDelay if parameters["delay"] <= 0.0 => {
                return Err(error("transport_delay requires a positive effective delay"));
            }
            Operation::Pid => validate_pid_tau(parameters["tau"])?,
            Operation::Sine => validate_sine_frequency(parameters["frequency"])?,
            Operation::Comparison => {
                for (kind, code) in [
                    ("default", definition.parameters["relation"]),
                    ("effective", parameters["relation"]),
                ] {
                    if Relation::from_code(code).is_none() {
                        return Err(error(format_args!(
                            "comparison {kind} relation requires an integer code from 0 to 5, received {code}"
                        )));
                    }
                }
            }
            Operation::Discrete(kind) => {
                control_rule(kind, &definition.parameters)
                    .map_err(|error| error.in_context("default"))?;
                control_rule(kind, &parameters).map_err(|error| error.in_context("effective"))?;
            }
            _ => {}
        }
        let output_inputs = match kind {
            Operation::SignedSum
            | Operation::Gain
            | Operation::Saturation
            | Operation::DeadZone
            | Operation::LogicBinary(_)
            | Operation::LogicNot
            | Operation::Comparison
            | Operation::Switch
            | Operation::Pid
            | Operation::Differentiator => definition.inputs.clone(),
            Operation::TransferFunction
                if transfer.as_ref().is_some_and(|block| block.direct != 0.0) =>
            {
                definition.inputs.clone()
            }
            _ => BTreeSet::new(),
        };
        Ok(Self {
            operation: kind,
            parameters,
            initial_state,
            output_inputs,
            history: BlockHistory::Empty,
            delay_history: DelayHistory::default(),
            transfer,
            sampled_signal,
        })
    }

    /// The caller uses these values to initialize or restart its continuous state.
    pub fn initial_state(&self) -> &Values {
        &self.initial_state
    }

    /// Commit the sampled behavior of this instance at an accepted timestamp.
    /// Repeated calls at that timestamp leave the committed sample unchanged.
    pub fn accept_sample(&mut self, values: &Evaluation<'_>) -> Result<(), BlockError> {
        if let Operation::Discrete(kind) = self.operation {
            return self.sample_control(kind, values, self.history.control());
        }
        if matches!(self.operation, Operation::TransportDelay) {
            let time = finite_time(values.time)?;
            if self.delay_history.latest_time() == Some(time) {
                return Ok(());
            }
            let output = self.delay_output(time)?;
            let input = value(values.inputs, "input", "u")?;
            self.delay_history.reserve(time, input).map_err(error)?;
            self.delay_history
                .accept(time, input, output, self.parameters["delay"]);
            return Ok(());
        }
        if let Some(sample) = self.stage_sample(values, false)? {
            self.commit_sample(sample);
        }
        Ok(())
    }

    /// Seed sampled block history from the current input at a new run's start time.
    /// Continuous state is initialized separately by the caller.
    pub fn restart(&mut self, values: &Evaluation<'_>) -> Result<(), BlockError> {
        if let Operation::Discrete(kind) = self.operation {
            return self.sample_control(kind, values, None);
        }
        if matches!(self.operation, Operation::TransportDelay) {
            let time = finite_time(values.time)?;
            let input = value(values.inputs, "input", "u")?;
            let mut fresh = DelayHistory::default();
            fresh.reserve(time, input).map_err(error)?;
            fresh.accept(
                time,
                input,
                self.parameters["initial"],
                self.parameters["delay"],
            );
            self.delay_history = fresh;
            return Ok(());
        }
        if let Some(sample) = self.stage_sample(values, true)? {
            self.commit_sample(sample);
        }
        Ok(())
    }

    pub(crate) fn derivative_input(&self) -> Option<&'static str> {
        matches!(
            self.operation,
            Operation::Integrator | Operation::TransferFunction | Operation::Pid
        )
        .then_some("u")
    }

    fn delay_output(&self, time: f64) -> Result<f64, BlockError> {
        self.delay_history
            .output(time, self.parameters["delay"], self.parameters["initial"])
            .map_err(error)
    }

    fn commit_sample(&mut self, sample: Sample) {
        self.history = BlockHistory::Input(sample);
    }

    fn sample_control(
        &mut self,
        kind: ControlKind,
        values: &Evaluation<'_>,
        previous: Option<Memory>,
    ) -> Result<(), BlockError> {
        let time = finite_time(values.time)?;
        if Memory::needs_sample(previous, time).map_err(error)? {
            let mut inputs = [0.0; 2];
            for (target, name) in inputs.iter_mut().zip(kind.inputs()) {
                *target = value(values.inputs, "input", name)?;
            }
            let next = self
                .control_rule(kind)
                .transition(previous, time, inputs)
                .map_err(error)?;
            self.history = BlockHistory::Control(next);
        }
        Ok(())
    }

    fn stage_sample(
        &self,
        values: &Evaluation<'_>,
        restart: bool,
    ) -> Result<Option<Sample>, BlockError> {
        let previous = if restart { None } else { self.history.input() };
        match self.operation {
            Operation::Differentiator => {
                let time = finite_time(values.time)?;
                Sample::differentiate(time, previous, || value(values.inputs, "input", "u"))
                    .map(Some)
            }
            Operation::UnitDelay => {
                let time = finite_time(values.time)?;
                if let Some(sample) = previous.filter(|sample| time == sample.time) {
                    return Ok(Some(sample));
                }
                let output = self.unit_delay_output(time, previous)?;
                let input = value(values.inputs, "input", "u")?;
                Ok(Some(Sample::capture(previous, time, input, output)))
            }
            _ => Ok(None),
        }
    }

    fn unit_delay_output(&self, time: f64, previous: Option<Sample>) -> Result<f64, BlockError> {
        Sample::unit_delay_output(
            previous,
            time,
            self.parameters["initial"],
            SamplePhase::Endpoint,
        )
        .map_err(error)
    }
}

impl Sample {
    pub(crate) fn differentiate(
        time: f64,
        previous: Option<Self>,
        input: impl FnOnce() -> Result<f64, BlockError>,
    ) -> Result<Self, BlockError> {
        if let Some(previous) = previous {
            if time == previous.time {
                return Ok(previous);
            }
            if time < previous.time {
                return Err(error(format_args!(
                    "sample time {time} precedes accepted time {}",
                    previous.time
                ))
                .terminal_trial());
            }
        }
        let input = input()?;
        let output = if let Some(previous) = previous {
            let elapsed = time - previous.time;
            if !elapsed.is_finite() {
                return Err(error("non-finite elapsed sample time"));
            }
            finite_result((input - previous.input) / elapsed)?
        } else {
            0.0
        };
        Ok(Self {
            time,
            input,
            output,
        })
    }
}

impl BlockEvaluator for BuiltIn {
    fn output_inputs(&self, output: &str) -> Result<&BTreeSet<String>, BlockError> {
        if matches!(self.operation, Operation::Mux | Operation::Demux) {
            return Err(error(
                "Mux and Demux are evaluated through a compiled diagram",
            ));
        }
        if output != "y" || matches!(self.operation, Operation::Scope) {
            return Err(error(format_args!("unknown output {output:?}")));
        }
        Ok(&self.output_inputs)
    }

    fn output(&self, output: &str, values: &Evaluation<'_>) -> Result<f64, BlockError> {
        self.output_inputs(output)?;
        let result = match self.operation {
            Operation::Mux | Operation::Demux => {
                unreachable!("routing requires a compiled diagram")
            }
            Operation::Scope => return Err(error("scope has no outputs")),
            Operation::Constant => self.parameters["value"],
            Operation::Step => {
                if finite_time(values.time)? < self.parameters["time"] {
                    self.parameters["before"]
                } else {
                    self.parameters["after"]
                }
            }
            Operation::Sine => sine::evaluate(
                finite_time(values.time)?,
                self.parameters["amplitude"],
                self.parameters["frequency"],
                self.parameters["phase"],
                self.parameters["offset"],
            )
            .map_err(error)?,
            Operation::SampledSignal => {
                let table = self
                    .sampled_signal
                    .as_ref()
                    .expect("resolved Sampled Signal");
                sampled_signal::evaluate(
                    finite_time(values.time)?,
                    &table.knots,
                    table.interpolation,
                )
            }
            Operation::SignedSum => {
                let mut sum = 0.0;
                for (input, sign) in &self.parameters {
                    sum += sign * value(values.inputs, "input", input)?;
                }
                sum
            }
            Operation::Gain => self.parameters["gain"] * value(values.inputs, "input", "u")?,
            Operation::Saturation => value(values.inputs, "input", "u")?
                .clamp(self.parameters["lower"], self.parameters["upper"]),
            Operation::DeadZone => {
                let input = value(values.inputs, "input", "u")?;
                input - input.clamp(self.parameters["lower"], self.parameters["upper"])
            }
            Operation::LogicBinary(gate) => gate
                .evaluate(
                    value(values.inputs, "input", "a")?,
                    value(values.inputs, "input", "b")?,
                )
                .map_err(error)?,
            Operation::LogicNot => {
                logic::not(value(values.inputs, "input", "u")?).map_err(error)?
            }
            Operation::Comparison => self.comparison_relation().evaluate(
                value(values.inputs, "input", "a")?,
                value(values.inputs, "input", "b")?,
            ),
            Operation::Switch => logic::select(
                value(values.inputs, "input", "control")?,
                value(values.inputs, "input", "off")?,
                value(values.inputs, "input", "on")?,
            )
            .map_err(error)?,
            Operation::Discrete(kind) => {
                let memory = self.history.control();
                Memory::needs_sample(memory, finite_time(values.time)?).map_err(error)?;
                memory.map_or_else(|| self.control_rule(kind).initial_output(), Memory::output)
            }
            Operation::TransportDelay => self.delay_output(finite_time(values.time)?)?,
            Operation::UnitDelay => {
                self.unit_delay_output(finite_time(values.time)?, self.history.input())?
            }
            Operation::TransferFunction => evaluate_terms(
                self.transfer
                    .as_ref()
                    .expect("resolved transfer function")
                    .output_terms(),
                values,
            )?,
            Operation::Pid => pid::Gains {
                kp: self.parameters["kp"],
                ki: self.parameters["ki"],
                kd: self.parameters["kd"],
                tau: self.parameters["tau"],
            }
            .output(
                value(values.inputs, "input", "u")?,
                || value(values.state, "state", "integral"),
                || value(values.state, "state", "filter"),
            )?,
            Operation::Integrator => value(values.state, "state", "x")?,
            Operation::Differentiator => {
                self.stage_sample(values, false)?
                    .expect("differentiator sample")
                    .output
            }
        };
        finite_result(result)
    }

    fn derivative(&self, state: &str, values: &Evaluation<'_>) -> Result<f64, BlockError> {
        match self.operation {
            Operation::Integrator if state == "x" => value(values.inputs, "input", "u"),
            Operation::TransferFunction => evaluate_terms(
                self.transfer
                    .as_ref()
                    .expect("resolved transfer function")
                    .derivative_terms(state)?,
                values,
            ),
            Operation::Pid if state == "integral" => Ok(pid::integral_rate(
                value(values.inputs, "input", "u")?,
                self.parameters["ki"],
            )),
            Operation::Pid if state == "filter" => finite_result(pid::filter_rate(
                value(values.inputs, "input", "u")?,
                self.parameters["kd"],
                self.parameters["tau"],
                || value(values.state, "state", "filter"),
            )?),
            _ => Err(error(format_args!("unknown continuous state {state:?}"))),
        }
    }
}

impl Operation {
    pub(crate) fn ordered_limits_name(self) -> Option<&'static str> {
        match self {
            Self::Saturation => Some("saturation"),
            Self::DeadZone => Some("dead_zone"),
            _ => None,
        }
    }

    fn validate_declarations(self, name: &str, definition: &Definition) -> Result<(), BlockError> {
        if matches!(self, Self::Mux | Self::Demux) {
            let (lanes, prefix, side) = match self {
                Self::Mux => {
                    check_names(name, "outputs", definition.outputs.iter(), &["y"])?;
                    (&definition.inputs, 'u', "inputs")
                }
                _ => {
                    check_names(name, "inputs", definition.inputs.iter(), &["u"])?;
                    (&definition.outputs, 'y', "outputs")
                }
            };
            check_names(name, "parameters", definition.parameters.keys(), &[])?;
            check_names(
                name,
                "continuous states",
                definition.initial_state.keys(),
                &[],
            )?;
            if lanes.is_empty() {
                return Err(error(format_args!(
                    "{name} requires at least one lane in its {side}"
                )));
            }
            for lane in 1..=lanes.len() {
                let expected = format!("{prefix}{lane}");
                if !lanes.contains(&expected) {
                    return Err(error(format_args!(
                        "{name} requires contiguous {side} {prefix}1 through {prefix}{}; missing {expected:?}",
                        lanes.len()
                    )));
                }
            }
            return Ok(());
        }
        let (inputs, parameters, states): (&[&str], &[&str], &[&str]) = match self {
            Self::Mux | Self::Demux => unreachable!("routing declarations were checked"),
            Self::Constant => (&[], &["value"], &[]),
            Self::Step => (&[], &["after", "before", "time"], &[]),
            Self::Sine => (&[], &["amplitude", "frequency", "offset", "phase"], &[]),
            Self::SampledSignal => (&[], &[], &[]),
            Self::SignedSum => (&[], &[], &[]),
            Self::Gain => (&["u"], &["gain"], &[]),
            Self::Saturation | Self::DeadZone => (&["u"], &["lower", "upper"], &[]),
            Self::TransportDelay => (&["u"], &["delay", "initial"], &[]),
            Self::UnitDelay => (&["u"], &["initial"], &[]),
            Self::TransferFunction => (&["u"], &[], &[]),
            Self::Pid => (&["u"], &["kd", "ki", "kp", "tau"], &["filter", "integral"]),
            Self::Integrator => (&["u"], &[], &["x"]),
            Self::Differentiator => (&["u"], &[], &[]),
            Self::LogicBinary(_) => (&["a", "b"], &[], &[]),
            Self::LogicNot => (&["u"], &[], &[]),
            Self::Comparison => (&["a", "b"], &["relation"], &[]),
            Self::Switch => (&["control", "off", "on"], &[], &[]),
            Self::Discrete(ControlKind::Relay) => (&["u"], &["initial", "lower", "upper"], &[]),
            Self::Discrete(ControlKind::Latch) => (&["reset", "set"], &["initial"], &[]),
            Self::Discrete(ControlKind::Timer) => (&["u"], &["duration"], &[]),
            Self::Scope => (&[], &[], &[]),
        };
        let outputs: &[&str] = if matches!(self, Self::Scope) {
            &[]
        } else {
            &["y"]
        };
        check_names(name, "outputs", definition.outputs.iter(), outputs)?;
        if matches!(self, Self::TransferFunction) {
            return check_names(name, "inputs", definition.inputs.iter(), inputs);
        }
        check_names(
            name,
            "continuous states",
            definition.initial_state.keys(),
            states,
        )?;
        if let Self::SignedSum = self {
            if definition.inputs.is_empty() || !definition.parameters.keys().eq(&definition.inputs)
            {
                return Err(error(
                    "signed_sum requires at least one input and a sign parameter for each input",
                ));
            }
        } else {
            if matches!(self, Self::Scope) {
                if definition.inputs.is_empty() {
                    return Err(error("scope requires at least one input"));
                }
            } else {
                check_names(name, "inputs", definition.inputs.iter(), inputs)?;
            }
            if !matches!(self, Self::SampledSignal) {
                check_names(name, "parameters", definition.parameters.keys(), parameters)?;
            }
        }
        Ok(())
    }
}

fn control_rule(kind: ControlKind, parameters: &Values) -> Result<Rule, BlockError> {
    let initial = || match parameters["initial"] {
        0.0 => Ok(false),
        1.0 => Ok(true),
        value => Err(error(format_args!(
            "{} initial requires 0 or 1, received {value}",
            kind.name()
        ))),
    };
    match kind {
        ControlKind::Relay => {
            let lower = parameters["lower"];
            let upper = parameters["upper"];
            if lower >= upper {
                return Err(error(format_args!(
                    "hysteresis_relay requires lower < upper, received lower={lower} and upper={upper}"
                )));
            }
            Ok(Rule::Relay {
                lower,
                upper,
                initial: initial()?,
            })
        }
        ControlKind::Latch => Ok(Rule::Latch {
            initial: initial()?,
        }),
        ControlKind::Timer => {
            let duration = parameters["duration"];
            if duration <= 0.0 {
                return Err(error(format_args!(
                    "on_delay_timer requires a positive duration, received {duration}"
                )));
            }
            Ok(Rule::Timer { duration })
        }
    }
}

/// Validate a Transfer Function definition and the overrides on all its declared
/// instances. This check accepts an unfinished graph without requiring drivers.
pub fn validate_transfer_function(document: &Document, id: &str) -> Result<(), BlockError> {
    let definition = document
        .definitions
        .get(id)
        .ok_or_else(|| BlockError::new(format!("unknown definition {id:?}")))?;
    if !matches!(&definition.kind, DefinitionKind::BuiltIn { operation } if operation == "transfer_function")
    {
        return Err(BlockError::new(format!(
            "definition {id:?} is not a transfer_function"
        )));
    }
    BuiltIn::resolve(
        document,
        &Instance {
            definition: id.into(),
            parameters: Values::new(),
            initial_state: Values::new(),
            disabled: None,
            parameter_refs: Default::default(),
        },
    )
    .map_err(|error| BlockError::new(format!("definition {id:?}: {error}")))?;

    let graphs =
        std::iter::once((None, &document.root)).chain(document.definitions.iter().filter_map(
            |(name, definition)| match &definition.kind {
                DefinitionKind::Subsystem { graph, .. } => Some((Some(name), graph)),
                _ => None,
            },
        ));
    for (subsystem, graph) in graphs {
        for (name, instance) in &graph.instances {
            if instance.definition != id
                || (instance.parameters.is_empty()
                    && instance.parameter_refs.is_empty()
                    && instance.initial_state.is_empty())
            {
                continue;
            }
            BuiltIn::resolve(document, instance).map_err(|error| {
                let scope =
                    subsystem.map_or_else(|| "root graph".into(), |id| format!("subsystem {id:?}"));
                BlockError::new(format!("{scope}, instance {name:?}: {error}"))
            })?;
        }
    }
    Ok(())
}

fn check_names<'a>(
    operation: &str,
    field: &str,
    names: impl Iterator<Item = &'a String>,
    expected: &[&str],
) -> Result<(), BlockError> {
    if names.map(String::as_str).eq(expected.iter().copied()) {
        Ok(())
    } else {
        Err(error(format_args!(
            "operation {operation:?} requires {field} {expected:?}"
        )))
    }
}

pub(crate) fn resolve_values(
    operation: &str,
    kind: &str,
    defaults: &Values,
    overrides: &Values,
) -> Result<Values, BlockError> {
    validate_values(operation, kind, defaults, None).map_err(error)?;
    validate_values(operation, kind, overrides, Some(defaults)).map_err(error)?;
    let mut values = defaults.clone();
    values.extend(overrides.iter().map(|(name, value)| (name.clone(), *value)));
    Ok(values)
}

fn validate_signs(parameters: &Values) -> Result<(), BlockError> {
    for (input, &sign) in parameters {
        validate_sign(input, sign)?;
    }
    Ok(())
}

pub(crate) fn validate_sign(input: &str, sign: f64) -> Result<(), BlockError> {
    if sign != -1.0 && sign != 1.0 {
        return Err(error(format_args!(
            "signed_sum sign for input {input:?} must be -1 or 1"
        )));
    }
    Ok(())
}

pub(crate) fn validate_pid_tau(tau: f64) -> Result<(), BlockError> {
    if tau <= 0.0 || !tau.is_finite() {
        Err(error("pid requires a positive finite tau"))
    } else {
        Ok(())
    }
}

pub(crate) fn validate_sine_frequency(frequency: f64) -> Result<(), BlockError> {
    if frequency < 0.0 || !frequency.is_finite() {
        Err(error("sine requires a nonnegative finite frequency"))
    } else {
        Ok(())
    }
}

pub(crate) fn validate_ordered_limits(
    operation: &str,
    lower: f64,
    upper: f64,
) -> Result<(), BlockError> {
    if lower > upper {
        return Err(error(format_args!(
            "{operation} requires lower <= upper, received lower={lower} and upper={upper}"
        )));
    }
    Ok(())
}

fn error_with_limits_context(kind: &str, error: BlockError) -> BlockError {
    BlockError::new(format!("invalid {kind} limits: {error}"))
}

pub(crate) fn value(values: &Values, kind: &str, name: &str) -> Result<f64, BlockError> {
    match values.get(name) {
        Some(value) if value.is_finite() => Ok(*value),
        Some(_) => Err(error(format_args!("non-finite {kind} {name:?}"))),
        None => Err(error(format_args!("missing {kind} {name:?}"))),
    }
}

fn finite_time(time: f64) -> Result<f64, BlockError> {
    if time.is_finite() {
        Ok(time)
    } else {
        Err(error("non-finite evaluation time"))
    }
}

pub(crate) fn finite_result(result: f64) -> Result<f64, BlockError> {
    if result.is_finite() {
        Ok(result)
    } else {
        Err(error("non-finite block output"))
    }
}

fn error(message: impl fmt::Display) -> BlockError {
    BlockError::new(message.to_string())
}
