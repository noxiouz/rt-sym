//! Slot bindings shared by the interpreter and native exporter.

use super::{
    at, qualify, Executable, Leaf, NumericSnapshot, Output, ParameterGroup, QualifiedName,
    SlotNames,
};
use crate::blocks::{finite_result, BlockError, Operation, Sample};
use crate::equations::{Binary, EquationInstance, Instruction, Operand, Target};
use std::collections::BTreeMap;
use std::sync::Arc;

#[derive(Debug)]
pub(super) struct Plan {
    pub outputs: Vec<Assignment>,
    pub derivatives: Vec<Assignment>,
    pub history_count: usize,
    stack_size: usize,
}

#[derive(Debug)]
pub(super) struct Assignment {
    pub slot: usize,
    name: Arc<QualifiedName>,
    pub operation: NumericOp,
}

#[derive(Debug, Clone, Copy)]
pub(super) enum Value {
    Signal(usize),
    Parameter(usize),
    State(usize),
}

#[derive(Debug)]
pub(super) enum NumericOp {
    Read(Value),
    Step {
        time: usize,
        before: usize,
        after: usize,
    },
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
    Sum(Box<[(usize, usize)]>),
    Differentiator {
        input: usize,
        history: usize,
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
            stack_size: 0,
        };
        for slot in order {
            let output = &outputs[slot];
            let leaf = &leaves[output.leaf];
            let parameter_slots = &parameters[&leaf.path].slots;
            let operation = match &leaf.block {
                Executable::BuiltIn(block) => match block.resolved_operation().0 {
                    Operation::Constant => {
                        NumericOp::Read(Value::Parameter(parameter_slots["value"]))
                    }
                    Operation::Step => NumericOp::Step {
                        time: parameter_slots["time"],
                        before: parameter_slots["before"],
                        after: parameter_slots["after"],
                    },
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
                    Operation::Integrator => NumericOp::Read(Value::State(leaf.states["x"])),
                    Operation::Differentiator => {
                        let history = plan.history_count;
                        plan.history_count += 1;
                        NumericOp::Differentiator {
                            input: output.inputs["u"],
                            history,
                        }
                    }
                    Operation::Scope => unreachable!("scope has no scheduled output"),
                },
                Executable::Equation(block) => plan.bind_expression(
                    block,
                    leaf,
                    parameter_slots,
                    Target::Output,
                    &output.name.member,
                )?,
            };
            plan.outputs.push(Assignment {
                slot,
                name: Arc::clone(&output.name),
                operation,
            });
        }
        for leaf in leaves {
            let parameters = &parameters[&leaf.path].slots;
            for (state, &slot) in &leaf.states {
                let operation = match &leaf.block {
                    Executable::BuiltIn(_) => NumericOp::Read(Value::Signal(leaf.inputs["u"])),
                    Executable::Equation(block) => {
                        plan.bind_expression(block, leaf, parameters, Target::Derivative, state)?
                    }
                };
                let (name, _) = names
                    .states
                    .get_key_value(&qualify(&leaf.path, state))
                    .expect("continuous state was assigned a name");
                plan.derivatives.push(Assignment {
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
                }
            })
            .collect();
        Ok(NumericOp::Expression {
            definition: Arc::clone(definition),
            line,
            instructions,
        })
    }

    pub fn evaluate(
        &self,
        time: f64,
        state: &[f64],
        parameters: &[f64],
        previous: Option<&[Option<Sample>]>,
    ) -> Result<(NumericSnapshot, Vec<Option<Sample>>), BlockError> {
        let mut evaluation = Evaluation {
            time,
            state,
            parameters,
            previous,
            signals: vec![0.0; self.outputs.len()],
            staged: vec![None; self.history_count],
            stack: Vec::with_capacity(self.stack_size),
        };
        for output in &self.outputs {
            evaluation.signals[output.slot] = output.evaluate(&mut evaluation, Target::Output)?;
        }
        let mut derivatives = vec![0.0; state.len()];
        for derivative in &self.derivatives {
            derivatives[derivative.slot] =
                derivative.evaluate(&mut evaluation, Target::Derivative)?;
        }
        Ok((
            NumericSnapshot {
                signals: evaluation.signals,
                derivatives,
            },
            evaluation.staged,
        ))
    }
}

struct Evaluation<'a> {
    time: f64,
    state: &'a [f64],
    parameters: &'a [f64],
    previous: Option<&'a [Option<Sample>]>,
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
            NumericOp::Sum(terms) => {
                let mut sum = 0.0;
                for &(parameter, input) in terms {
                    sum += parameters[parameter] * frame.signals[input];
                }
                finite_result(sum)
            }
            NumericOp::Differentiator { input, history } => Sample::differentiate(
                frame.time,
                frame.previous.and_then(|row| row[*history]),
                || Ok(frame.signals[*input]),
            )
            .map(|sample| {
                frame.staged[*history] = Some(sample);
                sample.output
            }),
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
