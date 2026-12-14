//! Slot bindings shared by the interpreter and native exporter.

use super::freeze::Activity;
use super::{
    at, qualify, Executable, Leaf, NumericSnapshot, Output, ParameterGroup, QualifiedName,
    SlotNames,
};
use crate::blocks::{finite_result, BlockError, Operation};
use crate::delay::{DelayHistory, Sample, SamplePhase};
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

    pub fn evaluate<A: Activity>(
        &self,
        input: Input<'_>,
        activity: A,
    ) -> Result<(NumericSnapshot, Vec<Option<Sample>>), BlockError> {
        let Input {
            time,
            state,
            parameters,
            previous,
            delays,
            phase,
        } = input;
        let mut evaluation = Evaluation {
            time,
            state,
            parameters,
            previous,
            delays,
            phase,
            signals: vec![0.0; self.outputs.len()],
            staged: if A::RETAIN_HELD_HISTORY && phase == SamplePhase::Endpoint {
                previous
                    .expect("activity is applied to an initialized run")
                    .to_vec()
            } else {
                vec![None; self.history_count]
            },
            stack: Vec::with_capacity(self.stack_size),
        };
        for output in &self.outputs {
            evaluation.signals[output.slot] = if activity.held(output.leaf) {
                activity.output(output.slot)
            } else {
                evaluation.time = activity.time(output.leaf, time);
                output.evaluate(&mut evaluation, Target::Output)?
            };
        }
        let mut derivatives = vec![0.0; state.len()];
        for derivative in &self.derivatives {
            if !activity.held(derivative.leaf) {
                evaluation.time = activity.time(derivative.leaf, time);
                derivatives[derivative.slot] =
                    derivative.evaluate(&mut evaluation, Target::Derivative)?;
            }
        }
        if phase == SamplePhase::Endpoint {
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
            evaluation.staged,
        ))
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
                        BlockError::new(error.to_string()).terminal_trial(),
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

pub(super) struct Input<'a> {
    pub time: f64,
    pub state: &'a [f64],
    pub parameters: &'a [f64],
    pub previous: Option<&'a [Option<Sample>]>,
    pub delays: &'a [DelayHistory],
    pub phase: SamplePhase,
}

struct Evaluation<'a> {
    time: f64,
    state: &'a [f64],
    parameters: &'a [f64],
    previous: Option<&'a [Option<Sample>]>,
    delays: &'a [DelayHistory],
    phase: SamplePhase,
    signals: Vec<f64>,
    staged: Vec<Option<Sample>>,
    stack: Vec<f64>,
}

impl Evaluation<'_> {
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
            } => Ok(if frame.time < parameters[*time] {
                parameters[*before]
            } else {
                parameters[*after]
            }),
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
            NumericOp::SampledSignal(table) => Ok(sampled_signal::evaluate(
                frame.time,
                &table.knots,
                table.interpolation,
            )),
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
                frame.staged[*history] = Some(sample);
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
            at(format_args!("{kind} {}", self.name), error)
        })
    }
}
