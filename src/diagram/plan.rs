//! Slot bindings shared by the interpreter and native exporter.

use super::freeze::Activity;
use super::{
    at, qualify, Executable, Leaf, NumericSnapshot, Output, ParameterGroup, QualifiedName,
    SlotNames,
};
use crate::blocks::{finite_result, BlockError, Operation};
use crate::delay::{DelayHistory, Sample, SamplePhase};
use crate::discrete::{Kind as ControlKind, Memory, Rule};
use crate::equation_functions::Function;
use crate::equations::{Binary, EquationInstance, Instruction, Operand, Target};
use crate::logic::{self, BinaryGate, Relation};
use crate::pid;
use crate::sampled_signal::{self, Table};
use crate::sine;
use crate::transfer::{LinearOperand, Term};
use std::collections::BTreeMap;
use std::sync::Arc;

#[derive(Debug)]
pub(super) struct Plan {
    pub outputs: Vec<Assignment>,
    pub derivatives: Vec<Assignment>,
    pub history_count: usize,
    pub delays: Vec<DelayCapture>,
    pub units: Vec<UnitCapture>,
    pub controls: Vec<ControlCapture>,
    pub control_preview: Vec<PreviewAssignment>,
    pub dormant_states: Vec<usize>,
    stack_size: usize,
}

#[derive(Debug)]
pub(super) struct DelayCapture {
    pub leaf: usize,
    pub input: usize,
    pub output: usize,
    pub delay: usize,
    pub name: Arc<QualifiedName>,
}

#[derive(Debug)]
pub(super) struct UnitCapture {
    pub leaf: usize,
    pub history: usize,
    pub input: usize,
    pub output: usize,
    pub name: Arc<QualifiedName>,
}

#[derive(Debug)]
pub(super) struct ControlCapture {
    pub leaf: usize,
    pub inputs: [usize; 2],
    pub rule: Rule,
    pub name: Arc<QualifiedName>,
}

#[derive(Debug)]
pub(super) struct PreviewAssignment {
    pub index: usize,
    inputs: Box<[usize]>,
}

pub(super) struct StagedHistory {
    pub samples: Vec<Option<Sample>>,
    pub controls: Vec<Option<Memory>>,
}

#[derive(Debug)]
pub(super) struct Assignment {
    pub slot: usize,
    pub leaf: usize,
    pub name: Arc<QualifiedName>,
    pub operation: NumericOp,
}

#[derive(Debug, Clone, Copy)]
pub(super) enum Value {
    Signal(usize),
    Parameter(usize),
    State(usize),
}

#[derive(Debug)]
pub(super) struct PidOutput {
    pub input: usize,
    pub integral: usize,
    pub filter: usize,
    pub kp: usize,
    pub ki: usize,
    pub kd: usize,
    pub tau: usize,
}

#[derive(Debug)]
pub(super) enum NumericOp {
    Zero,
    Read(Value),
    Step {
        time: usize,
        before: usize,
        after: usize,
    },
    Sine {
        amplitude: usize,
        frequency: usize,
        phase: usize,
        offset: usize,
    },
    SampledSignal(Arc<Table>),
    Gain {
        factor: usize,
        input: usize,
    },
    Saturation {
        input: usize,
        lower: usize,
        upper: usize,
    },
    DeadZone {
        input: usize,
        lower: usize,
        upper: usize,
    },
    LogicBinary {
        gate: BinaryGate,
        a: usize,
        b: usize,
    },
    LogicNot(usize),
    Comparison {
        relation: Relation,
        a: usize,
        b: usize,
    },
    Switch {
        control: usize,
        off: usize,
        on: usize,
    },
    Sum(Box<[(usize, usize)]>),
    Linear(Box<[(f64, Value)]>),
    PidOutput(Box<PidOutput>),
    PidIntegral {
        input: usize,
        ki: usize,
    },
    PidFilter {
        input: usize,
        filter: usize,
        kd: usize,
        tau: usize,
    },
    Differentiator {
        input: usize,
        history: usize,
    },
    TransportDelay {
        history: usize,
        delay: usize,
        initial: usize,
    },
    UnitDelay {
        history: usize,
        initial: usize,
    },
    Control {
        history: usize,
        initial: f64,
    },
    Expression {
        definition: Arc<str>,
        line: usize,
        instructions: Box<[NumericInstruction]>,
    },
}

#[derive(Debug)]
pub(super) enum NumericInstruction {
    Literal(f64),
    Read(Value),
    Negate,
    Binary(Binary),
    Call(Function),
}

impl NumericOp {
    fn signal_inputs(&self, mut push: impl FnMut(usize)) {
        let mut read = |value| {
            if let Value::Signal(slot) = value {
                push(slot);
            }
        };
        match self {
            Self::Read(value) => read(*value),
            Self::Gain { input, .. }
            | Self::Saturation { input, .. }
            | Self::DeadZone { input, .. }
            | Self::LogicNot(input)
            | Self::PidIntegral { input, .. }
            | Self::PidFilter { input, .. }
            | Self::Differentiator { input, .. } => push(*input),
            Self::LogicBinary { a, b, .. } | Self::Comparison { a, b, .. } => {
                push(*a);
                push(*b);
            }
            Self::Switch { control, off, on } => {
                push(*control);
                push(*off);
                push(*on);
            }
            Self::Sum(terms) => terms.iter().for_each(|&(_, input)| push(input)),
            Self::Linear(terms) => terms.iter().for_each(|&(_, value)| read(value)),
            Self::PidOutput(pid) => push(pid.input),
            Self::Expression { instructions, .. } => {
                for instruction in instructions.iter() {
                    if let NumericInstruction::Read(value) = *instruction {
                        read(value);
                    }
                }
            }
            Self::Zero
            | Self::Step { .. }
            | Self::Sine { .. }
            | Self::SampledSignal(_)
            | Self::TransportDelay { .. }
            | Self::UnitDelay { .. }
            | Self::Control { .. } => {}
        }
    }
}

impl Plan {
    pub fn lower(
        leaves: &[Leaf],
        outputs: &[Output],
        order: Vec<usize>,
        names: &SlotNames,
        parameters: &BTreeMap<Vec<String>, ParameterGroup>,
    ) -> Result<Self, BlockError> {
        let mut plan = Self {
            outputs: Vec::with_capacity(outputs.len()),
            derivatives: Vec::with_capacity(names.states.len()),
            history_count: 0,
            delays: Vec::new(),
            units: Vec::new(),
            controls: Vec::new(),
            control_preview: Vec::new(),
            dormant_states: Vec::new(),
            stack_size: 0,
        };
        for slot in order {
            let output = &outputs[slot];
            let leaf = &leaves[output.leaf];
            let parameter_slots = &parameters[&leaf.path].slots;
            let operation = match &leaf.block {
                None => match &output.routing {
                    Some(route) => NumericOp::Read(Value::Signal(output.inputs[&route.input])),
                    None => NumericOp::Zero,
                },
                Some(Executable::BuiltIn(block)) => match block.resolved_operation().0 {
                    Operation::Constant => {
                        NumericOp::Read(Value::Parameter(parameter_slots["value"]))
                    }
                    Operation::Step => NumericOp::Step {
                        time: parameter_slots["time"],
                        before: parameter_slots["before"],
                        after: parameter_slots["after"],
                    },
                    Operation::Sine => NumericOp::Sine {
                        amplitude: parameter_slots["amplitude"],
                        frequency: parameter_slots["frequency"],
                        phase: parameter_slots["phase"],
                        offset: parameter_slots["offset"],
                    },
                    Operation::SampledSignal => NumericOp::SampledSignal(Arc::clone(
                        block.sampled_signal().expect("resolved Sampled Signal"),
                    )),
                    Operation::SignedSum => NumericOp::Sum(
                        parameter_slots
                            .iter()
                            .map(|(name, &slot)| (slot, output.inputs[name]))
                            .collect(),
                    ),
                    Operation::Gain => NumericOp::Gain {
                        factor: parameter_slots["gain"],
                        input: output.inputs["u"],
                    },
                    Operation::Saturation => NumericOp::Saturation {
                        input: output.inputs["u"],
                        lower: parameter_slots["lower"],
                        upper: parameter_slots["upper"],
                    },
                    Operation::DeadZone => NumericOp::DeadZone {
                        input: output.inputs["u"],
                        lower: parameter_slots["lower"],
                        upper: parameter_slots["upper"],
                    },
                    Operation::LogicBinary(gate) => NumericOp::LogicBinary {
                        gate,
                        a: output.inputs["a"],
                        b: output.inputs["b"],
                    },
                    Operation::LogicNot => NumericOp::LogicNot(output.inputs["u"]),
                    Operation::Comparison => NumericOp::Comparison {
                        relation: block.comparison_relation(),
                        a: output.inputs["a"],
                        b: output.inputs["b"],
                    },
                    Operation::Switch => NumericOp::Switch {
                        control: output.inputs["control"],
                        off: output.inputs["off"],
                        on: output.inputs["on"],
                    },
                    Operation::Integrator => NumericOp::Read(Value::State(leaf.states["x"])),
                    Operation::Differentiator => {
                        let history = plan.history_count;
                        plan.history_count += 1;
                        NumericOp::Differentiator {
                            input: output.inputs["u"],
                            history,
                        }
                    }
                    Operation::TransportDelay => {
                        let history = plan.delays.len();
                        let delay = parameter_slots["delay"];
                        plan.delays.push(DelayCapture {
                            leaf: output.leaf,
                            input: leaf.require_input("u")?,
                            output: slot,
                            delay,
                            name: Arc::clone(&output.name),
                        });
                        NumericOp::TransportDelay {
                            history,
                            delay,
                            initial: parameter_slots["initial"],
                        }
                    }
                    Operation::UnitDelay => {
                        let history = plan.history_count;
                        plan.history_count += 1;
                        plan.units.push(UnitCapture {
                            leaf: output.leaf,
                            history,
                            input: leaf.require_input("u")?,
                            output: slot,
                            name: Arc::clone(&output.name),
                        });
                        NumericOp::UnitDelay {
                            history,
                            initial: parameter_slots["initial"],
                        }
                    }
                    Operation::Discrete(kind) => {
                        let first = leaf.require_input(kind.inputs()[0])?;
                        let second = if matches!(kind, ControlKind::Latch) {
                            leaf.require_input(kind.inputs()[1])?
                        } else {
                            first
                        };
                        let rule = block.control_rule(kind);
                        let history = plan.controls.len();
                        plan.controls.push(ControlCapture {
                            leaf: output.leaf,
                            inputs: [first, second],
                            rule,
                            name: Arc::clone(&output.name),
                        });
                        NumericOp::Control {
                            history,
                            initial: rule.initial_output(),
                        }
                    }
                    Operation::TransferFunction => bind_linear(
                        leaf,
                        block
                            .transfer_function()
                            .expect("resolved transfer function")
                            .output_terms(),
                    ),
                    Operation::Pid => NumericOp::PidOutput(Box::new(PidOutput {
                        input: output.inputs["u"],
                        integral: leaf.states["integral"],
                        filter: leaf.states["filter"],
                        kp: parameter_slots["kp"],
                        ki: parameter_slots["ki"],
                        kd: parameter_slots["kd"],
                        tau: parameter_slots["tau"],
                    })),
                    Operation::Mux | Operation::Demux => NumericOp::Read(Value::Signal(
                        output.inputs[&output.routing.as_ref().expect("routing input").input],
                    )),
                    Operation::Scope => unreachable!("scope has no scheduled output"),
                },
                Some(Executable::Equation(block)) => plan.bind_expression(
                    block,
                    leaf,
                    parameter_slots,
                    Target::Output,
                    &output.name.member,
                )?,
            };
            plan.outputs.push(Assignment {
                leaf: output.leaf,
                slot,
                name: Arc::clone(&output.name),
                operation,
            });
        }
        plan.control_preview = plan.control_preview(outputs);
        for (leaf_index, leaf) in leaves.iter().enumerate() {
            let Some(block) = &leaf.block else {
                plan.dormant_states.extend(leaf.states.values().copied());
                continue;
            };
            let parameters = &parameters[&leaf.path].slots;
            for (state, &slot) in &leaf.states {
                let operation = match block {
                    Executable::BuiltIn(block) => match block.resolved_operation().0 {
                        Operation::TransferFunction => bind_linear(
                            leaf,
                            block
                                .transfer_function()
                                .expect("resolved transfer function")
                                .derivative_terms(state)?,
                        ),
                        Operation::Pid if state == "integral" => NumericOp::PidIntegral {
                            input: leaf.inputs["u"],
                            ki: parameters["ki"],
                        },
                        Operation::Pid => NumericOp::PidFilter {
                            input: leaf.inputs["u"],
                            filter: slot,
                            kd: parameters["kd"],
                            tau: parameters["tau"],
                        },
                        _ => NumericOp::Read(Value::Signal(leaf.inputs["u"])),
                    },
                    Executable::Equation(block) => {
                        plan.bind_expression(block, leaf, parameters, Target::Derivative, state)?
                    }
                };
                let (name, _) = names
                    .states
                    .get_key_value(&qualify(&leaf.path, state))
                    .expect("continuous state was assigned a name");
                plan.derivatives.push(Assignment {
                    leaf: leaf_index,
                    slot,
                    name: Arc::clone(name),
                    operation,
                });
            }
        }
        Ok(plan)
    }

    fn bind_expression(
        &mut self,
        block: &EquationInstance,
        leaf: &Leaf,
        parameters: &BTreeMap<String, usize>,
        target: Target,
        name: &str,
    ) -> Result<NumericOp, BlockError> {
        let (definition, line, expression) = block.instruction_source(target, name)?;
        let mut depth = 0;
        let instructions = expression
            .iter()
            .map(|instruction| {
                match instruction {
                    Instruction::Binary(_) => depth -= 1,
                    Instruction::Call(function) => depth -= function.arity() - 1,
                    Instruction::Negate => {}
                    _ => depth += 1,
                }
                self.stack_size = self.stack_size.max(depth);
                match instruction {
                    Instruction::Literal(value) => NumericInstruction::Literal(*value),
                    Instruction::Read(operand, name) => NumericInstruction::Read(match operand {
                        Operand::Input => Value::Signal(leaf.inputs[name]),
                        Operand::State => Value::State(leaf.states[name]),
                        Operand::Parameter => Value::Parameter(parameters[name]),
                    }),
                    Instruction::Negate => NumericInstruction::Negate,
                    Instruction::Binary(op) => NumericInstruction::Binary(*op),
                    Instruction::Call(function) => NumericInstruction::Call(*function),
                }
            })
            .collect();
        Ok(NumericOp::Expression {
            definition: Arc::clone(definition),
            line,
            instructions,
        })
    }

    fn control_preview(&self, outputs: &[Output]) -> Vec<PreviewAssignment> {
        if self.controls.is_empty() {
            return Vec::new();
        }
        let mut needed = vec![false; outputs.len()];
        for capture in &self.controls {
            for slot in capture.inputs {
                needed[slot] = true;
            }
        }
        let mut preview = Vec::new();
        for (index, assignment) in self.outputs.iter().enumerate().rev() {
            if needed[assignment.slot] {
                let inputs: Box<[_]> = outputs[assignment.slot].inputs.values().copied().collect();
                for &input in &inputs {
                    needed[input] = true;
                }
                preview.push(PreviewAssignment { index, inputs });
            }
        }
        preview.reverse();
        preview
    }

    fn sample_controls<A: Activity>(
        &self,
        evaluation: &mut Evaluation<'_>,
        time: f64,
        activity: A,
        settle: bool,
    ) -> Result<(), BlockError> {
        let mut due = Vec::new();
        for (index, capture) in self.controls.iter().enumerate() {
            if activity.held(capture.leaf) {
                continue;
            }
            let local = activity.time(capture.leaf, time);
            let previous = evaluation.controls.get(index).copied().flatten();
            if Memory::needs_sample(previous, local).map_err(|error| capture.error(error))?
                || settle
            {
                due.push((index, local));
            }
        }
        if due.is_empty() {
            return Ok(());
        }
        let needed = self.preview_inputs(due.iter().map(|&(index, _)| index), activity);
        let mut staged = evaluation.controls.to_vec();
        staged.resize(self.controls.len(), None);
        evaluation.record_samples = false;
        for _ in 0..if settle { 32 } else { 1 } {
            self.evaluate_preview(evaluation, time, activity, &needed)?;
            for &(index, local) in &due {
                let capture = &self.controls[index];
                let prior = evaluation.controls.get(index).copied().flatten();
                let inputs = capture.inputs.map(|slot| evaluation.signals[slot]);
                staged[index] = Some(
                    capture
                        .rule
                        .transition(prior, local, inputs)
                        .map_err(|error| capture.error(error))?,
                );
            }
            if !settle || evaluation.pending_controls == staged {
                evaluation.pending_controls = staged;
                evaluation.record_samples = true;
                return Ok(());
            }
            // Each proposal is based on the same accepted memory, including an
            // armed deadline. Only the signals read by the proposal are provisional.
            std::mem::swap(&mut staged, &mut evaluation.pending_controls);
            if staged.is_empty() {
                staged = evaluation.controls.to_vec();
                staged.resize(self.controls.len(), None);
            }
        }
        Err(
            BlockError::new("event chatter: sampled controls did not settle within 32 rounds")
                .terminal_trial(),
        )
    }

    fn preview_inputs(
        &self,
        controls: impl IntoIterator<Item = usize>,
        activity: impl Activity,
    ) -> Vec<bool> {
        let mut needed = vec![false; self.outputs.len()];
        for index in controls {
            let capture = &self.controls[index];
            if !activity.held(capture.leaf) {
                for slot in capture.inputs {
                    needed[slot] = true;
                }
            }
        }
        // A frozen output stands in for its whole input dependency chain.
        for preview in self.control_preview.iter().rev() {
            let assignment = &self.outputs[preview.index];
            if needed[assignment.slot] && !activity.held(assignment.leaf) {
                for &input in &preview.inputs {
                    needed[input] = true;
                }
            }
        }
        needed
    }

    fn evaluate_preview(
        &self,
        evaluation: &mut Evaluation<'_>,
        time: f64,
        activity: impl Activity,
        needed: &[bool],
    ) -> Result<(), BlockError> {
        for preview in &self.control_preview {
            let assignment = &self.outputs[preview.index];
            if needed[assignment.slot] {
                evaluation.output(assignment, time, activity)?;
            }
        }
        Ok(())
    }

    pub(super) fn relay_guards(
        &self,
        input: Input<'_>,
        relays: &[usize],
        activity: impl Activity,
    ) -> Result<Vec<bool>, BlockError> {
        let needed = self.preview_inputs(relays.iter().copied(), activity);
        let mut evaluation = self.frame(input, Vec::new(), false);
        self.evaluate_preview(&mut evaluation, input.time, activity, &needed)?;
        Ok(relays
            .iter()
            .map(|&index| {
                let capture = &self.controls[index];
                !activity.held(capture.leaf)
                    && capture.rule.crossed(
                        input.controls.get(index).copied().flatten(),
                        evaluation.signals[capture.inputs[0]],
                    )
            })
            .collect())
    }

    pub(super) fn signal_preview(&self, slot: usize) -> Vec<PreviewAssignment> {
        let mut needed = vec![false; self.outputs.len()];
        needed[slot] = true;
        let mut preview = Vec::new();
        for (index, assignment) in self.outputs.iter().enumerate().rev() {
            if needed[assignment.slot] {
                let mut inputs = Vec::new();
                assignment.operation.signal_inputs(|input| {
                    needed[input] = true;
                    inputs.push(input);
                });
                preview.push(PreviewAssignment {
                    index,
                    inputs: inputs.into_boxed_slice(),
                });
            }
        }
        preview.reverse();
        preview
    }

    pub(super) fn trial_signal(
        &self,
        input: Input<'_>,
        slot: usize,
        schedule: &[PreviewAssignment],
        activity: impl Activity,
    ) -> Result<f64, BlockError> {
        let mut needed = vec![false; self.outputs.len()];
        needed[slot] = true;
        for preview in schedule.iter().rev() {
            let assignment = &self.outputs[preview.index];
            if needed[assignment.slot] && !activity.held(assignment.leaf) {
                for &upstream in &preview.inputs {
                    needed[upstream] = true;
                }
            }
        }
        let mut evaluation = self.frame(input, Vec::new(), false);
        for preview in schedule {
            let assignment = &self.outputs[preview.index];
            if needed[assignment.slot] {
                evaluation.output(assignment, input.time, activity)?;
            }
        }
        Ok(evaluation.signals[slot])
    }

    pub fn evaluate<A: Activity>(
        &self,
        input: Input<'_>,
        activity: A,
        settle: bool,
    ) -> Result<(NumericSnapshot, StagedHistory), BlockError> {
        let Input {
            time,
            state,
            previous,
            phase,
            ..
        } = input;
        let samples = if A::RETAIN_HELD_HISTORY && phase != SamplePhase::Trial {
            previous
                .expect("activity is applied to an initialized run")
                .to_vec()
        } else {
            vec![None; self.history_count]
        };
        let mut evaluation = self.frame(input, samples, true);
        if !self.controls.is_empty()
            && (phase == SamplePhase::Endpoint || (phase == SamplePhase::Refresh && settle))
        {
            self.sample_controls(&mut evaluation, time, activity, settle)?;
        }
        for output in &self.outputs {
            evaluation.output(output, time, activity)?;
        }
        let mut derivatives = vec![0.0; state.len()];
        for derivative in &self.derivatives {
            if !activity.held(derivative.leaf) {
                evaluation.time = activity.time(derivative.leaf, time);
                derivatives[derivative.slot] =
                    derivative.evaluate(&mut evaluation, Target::Derivative)?;
            }
        }
        if phase != SamplePhase::Trial {
            for capture in &self.units {
                if activity.held(capture.leaf) {
                    continue;
                }
                evaluation.staged[capture.history] = Some(Sample::capture(
                    previous.and_then(|samples| samples[capture.history]),
                    activity.time(capture.leaf, time),
                    evaluation.signals[capture.input],
                    evaluation.signals[capture.output],
                ));
            }
        }
        Ok((
            NumericSnapshot {
                signals: evaluation.signals,
                derivatives,
            },
            StagedHistory {
                samples: evaluation.staged,
                controls: evaluation.pending_controls,
            },
        ))
    }

    fn frame<'a>(
        &self,
        input: Input<'a>,
        staged: Vec<Option<Sample>>,
        record_samples: bool,
    ) -> Evaluation<'a> {
        Evaluation {
            time: input.time,
            state: input.state,
            parameters: input.parameters,
            previous: input.previous,
            controls: input.controls,
            delays: input.delays,
            phase: input.phase,
            signals: vec![0.0; self.outputs.len()],
            staged,
            pending_controls: Vec::new(),
            stack: Vec::with_capacity(self.stack_size),
            record_samples,
            left_limit: false,
        }
    }

    pub fn accept_delays(
        &self,
        delays: &mut [DelayHistory],
        time: f64,
        parameters: &[f64],
        signals: &[f64],
        activity: impl Activity,
    ) -> Result<(), BlockError> {
        for (capture, history) in self.delays.iter().zip(delays.iter_mut()) {
            if activity.held(capture.leaf) {
                continue;
            }
            history
                .reserve(activity.time(capture.leaf, time), signals[capture.input])
                .map_err(|error| {
                    at(
                        format_args!("output {}", capture.name),
                        BlockError::new(error.to_string())
                            .terminal_trial()
                            .with_member(Arc::clone(&capture.name), true),
                    )
                })?;
        }
        for (capture, history) in self.delays.iter().zip(delays) {
            if activity.held(capture.leaf) {
                continue;
            }
            history.accept(
                activity.time(capture.leaf, time),
                signals[capture.input],
                signals[capture.output],
                parameters[capture.delay],
            );
        }
        Ok(())
    }
}

impl ControlCapture {
    fn error(&self, error: crate::discrete::TransitionError) -> BlockError {
        at(
            format_args!("output {}", self.name),
            BlockError::new(error.to_string()).with_member(Arc::clone(&self.name), true),
        )
    }
}

fn bind_linear<'a>(leaf: &Leaf, terms: impl Iterator<Item = Term<'a>>) -> NumericOp {
    NumericOp::Linear(
        terms
            .map(|(coefficient, operand)| {
                (
                    coefficient,
                    match operand {
                        LinearOperand::Input => Value::Signal(leaf.inputs["u"]),
                        LinearOperand::State(name) => Value::State(leaf.states[name]),
                    },
                )
            })
            .collect(),
    )
}

#[derive(Clone, Copy)]
pub(super) struct Input<'a> {
    pub time: f64,
    pub state: &'a [f64],
    pub parameters: &'a [f64],
    pub previous: Option<&'a [Option<Sample>]>,
    pub controls: &'a [Option<Memory>],
    pub delays: &'a [DelayHistory],
    pub phase: SamplePhase,
}

struct Evaluation<'a> {
    time: f64,
    state: &'a [f64],
    parameters: &'a [f64],
    previous: Option<&'a [Option<Sample>]>,
    controls: &'a [Option<Memory>],
    pending_controls: Vec<Option<Memory>>,
    delays: &'a [DelayHistory],
    phase: SamplePhase,
    signals: Vec<f64>,
    staged: Vec<Option<Sample>>,
    stack: Vec<f64>,
    record_samples: bool,
    left_limit: bool,
}

impl Evaluation<'_> {
    fn output(
        &mut self,
        output: &Assignment,
        time: f64,
        activity: impl Activity,
    ) -> Result<(), BlockError> {
        self.signals[output.slot] = if activity.held(output.leaf) {
            activity.output(output.slot)
        } else {
            self.time = activity.time(output.leaf, time);
            self.left_limit = activity.left_limit(output.leaf, self.time);
            output.evaluate(self, Target::Output)?
        };
        Ok(())
    }

    fn read(&self, value: Value) -> f64 {
        match value {
            Value::Signal(slot) => self.signals[slot],
            Value::Parameter(slot) => self.parameters[slot],
            Value::State(slot) => self.state[slot],
        }
    }

    fn expression(&mut self, instructions: &[NumericInstruction]) -> Result<f64, BlockError> {
        for instruction in instructions {
            let value = match *instruction {
                NumericInstruction::Literal(value) => value,
                NumericInstruction::Read(value) => self.read(value),
                NumericInstruction::Negate => -self.stack.pop().expect("compiled unary operand"),
                NumericInstruction::Binary(operator) => {
                    let right = self.stack.pop().expect("compiled right operand");
                    let left = self.stack.pop().expect("compiled left operand");
                    operator.apply(left, right)?
                }
                NumericInstruction::Call(function) => function.evaluate(&mut self.stack)?,
            };
            self.stack.push(value);
        }
        Ok(self.stack.pop().expect("compiled expression result"))
    }
}

impl Assignment {
    fn evaluate(&self, frame: &mut Evaluation<'_>, target: Target) -> Result<f64, BlockError> {
        let parameters = frame.parameters;
        let result = match &self.operation {
            NumericOp::Zero => Ok(0.0),
            NumericOp::Read(value) => Ok(frame.read(*value)),
            NumericOp::Step {
                time,
                before,
                after,
            } => Ok(
                if frame.time < parameters[*time]
                    || (frame.left_limit && frame.time == parameters[*time])
                {
                    parameters[*before]
                } else {
                    parameters[*after]
                },
            ),
            NumericOp::Sine {
                amplitude,
                frequency,
                phase,
                offset,
            } => sine::evaluate(
                frame.time,
                parameters[*amplitude],
                parameters[*frequency],
                parameters[*phase],
                parameters[*offset],
            )
            .map_err(|error| BlockError::new(error.to_string())),
            NumericOp::SampledSignal(table) => {
                let evaluate = if frame.left_limit {
                    sampled_signal::evaluate_left
                } else {
                    sampled_signal::evaluate
                };
                Ok(evaluate(frame.time, &table.knots, table.interpolation))
            }
            NumericOp::Gain { factor, input } => {
                finite_result(parameters[*factor] * frame.signals[*input])
            }
            NumericOp::Saturation {
                input,
                lower,
                upper,
            } => Ok(frame.signals[*input].clamp(parameters[*lower], parameters[*upper])),
            NumericOp::DeadZone {
                input,
                lower,
                upper,
            } => {
                let input = frame.signals[*input];
                finite_result(input - input.clamp(parameters[*lower], parameters[*upper]))
            }
            NumericOp::LogicBinary { gate, a, b } => gate
                .evaluate(frame.signals[*a], frame.signals[*b])
                .map_err(|error| BlockError::new(error.to_string())),
            NumericOp::LogicNot(input) => logic::not(frame.signals[*input])
                .map_err(|error| BlockError::new(error.to_string())),
            NumericOp::Comparison { relation, a, b } => {
                Ok(relation.evaluate(frame.signals[*a], frame.signals[*b]))
            }
            NumericOp::Switch { control, off, on } => logic::select(
                frame.signals[*control],
                frame.signals[*off],
                frame.signals[*on],
            )
            .map_err(|error| BlockError::new(error.to_string())),
            NumericOp::Sum(terms) => {
                let mut sum = 0.0;
                for &(parameter, input) in terms {
                    sum += parameters[parameter] * frame.signals[input];
                }
                finite_result(sum)
            }
            NumericOp::Linear(terms) => {
                let mut sum = 0.0;
                for &(coefficient, value) in terms {
                    sum += coefficient * frame.read(value);
                }
                finite_result(sum)
            }
            NumericOp::PidOutput(slots) => pid::Gains {
                kp: parameters[slots.kp],
                ki: parameters[slots.ki],
                kd: parameters[slots.kd],
                tau: parameters[slots.tau],
            }
            .output(
                frame.signals[slots.input],
                || Ok(frame.state[slots.integral]),
                || Ok(frame.state[slots.filter]),
            )
            .and_then(finite_result),
            NumericOp::PidIntegral { input, ki } => {
                Ok(pid::integral_rate(frame.signals[*input], parameters[*ki]))
            }
            NumericOp::PidFilter {
                input,
                filter,
                kd,
                tau,
            } => pid::filter_rate(
                frame.signals[*input],
                parameters[*kd],
                parameters[*tau],
                || Ok(frame.state[*filter]),
            )
            .and_then(finite_result),
            NumericOp::Differentiator { input, history } => Sample::differentiate(
                frame.time,
                frame.previous.and_then(|row| row[*history]),
                || Ok(frame.signals[*input]),
            )
            .map(|sample| {
                if frame.record_samples {
                    frame.staged[*history] = Some(sample);
                }
                sample.output
            }),
            NumericOp::TransportDelay {
                history,
                delay,
                initial,
            } => {
                let initial = parameters[*initial];
                match frame.delays.get(*history) {
                    Some(history) => history
                        .output(frame.time, parameters[*delay], initial)
                        .map_err(|error| BlockError::new(error.to_string()).terminal_trial()),
                    None => Ok(initial),
                }
            }
            NumericOp::UnitDelay { history, initial } => Sample::unit_delay_output(
                frame.previous.and_then(|samples| samples[*history]),
                frame.time,
                parameters[*initial],
                frame.phase,
            )
            .map_err(|error| BlockError::new(error.to_string()).terminal_trial()),
            NumericOp::Control { history, initial } => Ok(frame
                .pending_controls
                .get(*history)
                .or_else(|| frame.controls.get(*history))
                .copied()
                .flatten()
                .map_or(*initial, Memory::output)),
            NumericOp::Expression {
                definition,
                line,
                instructions,
            } => frame.expression(instructions).map_err(|error| {
                at(
                    format_args!(
                        "equation definition {definition:?}, line {line}, {target} {:?}",
                        self.name.member
                    ),
                    error,
                )
            }),
        };
        result.map_err(|error| {
            let kind = match target {
                Target::Output => "output",
                Target::Derivative => "derivative",
            };
            at(
                format_args!("{kind} {}", self.name),
                error.with_member(Arc::clone(&self.name), matches!(target, Target::Output)),
            )
        })
    }
}
