//! Compilation and evaluation of first-order equation blocks.

use crate::blocks::{resolve_values, value, BlockError, BlockEvaluator, Evaluation, Values};
use crate::equation_functions::Function;
use crate::project_variables::resolved_overrides;
use crate::{Definition, DefinitionKind, Document, Instance};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::sync::Arc;

/// Executable equations and defaults shared by all instances of one definition.
#[derive(Debug, Clone)]
pub struct CompiledEquation(Arc<Equation>);

#[derive(Debug)]
struct Equation {
    id: Arc<str>,
    parameters: Values,
    project_variables: Option<Arc<Values>>,
    initial_state: Values,
    outputs: BTreeMap<String, Expression>,
    derivatives: BTreeMap<String, Expression>,
}

/// One equation block with independently resolved parameters and initial state.
#[derive(Debug)]
pub struct EquationInstance {
    equation: CompiledEquation,
    parameters: Values,
    initial_state: Values,
}

impl CompiledEquation {
    /// Compile and resolve an embedded equation definition from a model.
    pub fn compile(document: &Document, definition_id: &str) -> Result<Self, BlockError> {
        let variables = (!document.project_variables.is_empty())
            .then(|| Arc::new(document.project_variables.clone()));
        Self::compile_with_variables(document, definition_id, variables)
    }

    pub(crate) fn compile_with_variables(
        document: &Document,
        definition_id: &str,
        project_variables: Option<Arc<Values>>,
    ) -> Result<Self, BlockError> {
        let definition = document
            .definitions
            .get(definition_id)
            .ok_or_else(|| BlockError::new(format!("unknown definition {definition_id:?}")))?;
        let DefinitionKind::Equation { source } = &definition.kind else {
            return Err(BlockError::new(format!(
                "definition {definition_id:?} is not an equation"
            )));
        };
        let context = format!("equation definition {definition_id:?}");
        let symbols = symbols(definition).map_err(|error| contextual(&context, error))?;
        let mut outputs = BTreeMap::new();
        let mut derivatives = BTreeMap::new();
        for (index, line) in source.lines().enumerate() {
            if line.trim().is_empty() {
                continue;
            }
            let line_number = index + 1;
            compile_line(
                line,
                line_number,
                definition,
                &symbols,
                &mut outputs,
                &mut derivatives,
            )
            .map_err(|error| contextual(&format!("{context}, line {line_number}"), error))?;
        }
        require_assignments(&context, "output", &definition.outputs, &outputs)?;
        require_assignments(
            &context,
            "state derivative",
            definition.initial_state.keys(),
            &derivatives,
        )?;
        Ok(Self(Arc::new(Equation {
            id: definition_id.into(),
            parameters: definition.parameters.clone(),
            project_variables,
            initial_state: definition.initial_state.clone(),
            outputs,
            derivatives,
        })))
    }

    /// Apply an instance's overrides and share the compiled expressions.
    pub fn instantiate(&self, instance: &Instance) -> Result<EquationInstance, BlockError> {
        let definition = &self.0;
        if instance.definition != *definition.id {
            return Err(BlockError::new(format!(
                "instance refers to definition {:?}, expected equation definition {:?}",
                instance.definition, definition.id
            )));
        }
        let context = format!("equation definition {:?}", definition.id);
        let empty = Values::new();
        let project_variables = definition.project_variables.as_deref().unwrap_or(&empty);
        let overrides = resolved_overrides(&context, project_variables, instance)
            .map_err(|error| BlockError::new(error.to_string()))?;
        Ok(EquationInstance {
            equation: self.clone(),
            parameters: resolve_values(&context, "parameter", &definition.parameters, &overrides)?,
            initial_state: resolve_values(
                &context,
                "initial state",
                &definition.initial_state,
                &instance.initial_state,
            )?,
        })
    }
}

impl EquationInstance {
    /// The caller uses these values to initialize or restart its continuous state.
    pub fn initial_state(&self) -> &Values {
        &self.initial_state
    }

    pub(crate) fn parameters(&self) -> &Values {
        &self.parameters
    }

    pub(crate) fn derivative_inputs(&self, state: &str) -> Result<&BTreeSet<String>, BlockError> {
        Ok(&self.expression(Target::Derivative, state)?.inputs)
    }

    pub(crate) fn instruction_source(
        &self,
        target: Target,
        name: &str,
    ) -> Result<(&Arc<str>, usize, &[Instruction]), BlockError> {
        let expression = self.expression(target, name)?;
        Ok((
            &self.equation.0.id,
            expression.line,
            &expression.instructions,
        ))
    }

    fn expression(&self, target: Target, name: &str) -> Result<&Expression, BlockError> {
        let equation = &self.equation.0;
        let expressions = match target {
            Target::Output => &equation.outputs,
            Target::Derivative => &equation.derivatives,
        };
        expressions.get(name).ok_or_else(|| {
            BlockError::new(format!(
                "equation definition {:?}: unknown {target} {name:?}",
                equation.id
            ))
        })
    }

    fn evaluate(
        &self,
        target: Target,
        name: &str,
        values: &Evaluation<'_>,
    ) -> Result<f64, BlockError> {
        let expression = self.expression(target, name)?;
        expression
            .evaluate(&self.parameters, values)
            .map_err(|error| {
                contextual(
                    &format!(
                        "equation definition {:?}, line {}, {target} {name:?}",
                        self.equation.0.id, expression.line
                    ),
                    error,
                )
            })
    }
}

impl BlockEvaluator for EquationInstance {
    fn output_inputs(&self, output: &str) -> Result<&BTreeSet<String>, BlockError> {
        Ok(&self.expression(Target::Output, output)?.inputs)
    }

    fn output(&self, output: &str, values: &Evaluation<'_>) -> Result<f64, BlockError> {
        self.evaluate(Target::Output, output, values)
    }

    fn derivative(&self, state: &str, values: &Evaluation<'_>) -> Result<f64, BlockError> {
        self.evaluate(Target::Derivative, state, values)
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Target {
    Output,
    Derivative,
}

impl fmt::Display for Target {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Output => "output",
            Self::Derivative => "state derivative",
        })
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum Operand {
    Input,
    Parameter,
    State,
}

impl Operand {
    fn name(self) -> &'static str {
        match self {
            Self::Input => "input",
            Self::Parameter => "parameter",
            Self::State => "state",
        }
    }
}

#[derive(Debug)]
pub(crate) enum Instruction {
    Literal(f64),
    Read(Operand, String),
    Negate,
    Binary(Binary),
    Call(Function),
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum Binary {
    Add,
    Subtract,
    Multiply,
    Divide,
}

#[derive(Debug)]
struct Expression {
    line: usize,
    instructions: Vec<Instruction>,
    inputs: BTreeSet<String>,
}

impl Expression {
    fn evaluate(&self, parameters: &Values, values: &Evaluation<'_>) -> Result<f64, BlockError> {
        let mut stack: Vec<f64> = Vec::new();
        for instruction in &self.instructions {
            let result = match instruction {
                Instruction::Literal(number) => *number,
                Instruction::Read(operand, name) => {
                    let bindings = match operand {
                        Operand::Input => values.inputs,
                        Operand::Parameter => parameters,
                        Operand::State => values.state,
                    };
                    value(bindings, operand.name(), name)?
                }
                // The parser emits operands before their operators.
                Instruction::Negate => -stack.pop().expect("unary operand"),
                Instruction::Binary(operator) => {
                    let right = stack.pop().expect("right operand");
                    let left = stack.pop().expect("left operand");
                    operator.apply(left, right)?
                }
                Instruction::Call(function) => function.evaluate(&mut stack)?,
            };
            stack.push(result);
        }
        Ok(stack.pop().expect("expression result"))
    }
}

impl Binary {
    fn precedence(self) -> u8 {
        match self {
            Self::Add | Self::Subtract => 1,
            Self::Multiply | Self::Divide => 2,
        }
    }

    pub(crate) fn apply(self, left: f64, right: f64) -> Result<f64, BlockError> {
        let result = match self {
            Self::Add => left + right,
            Self::Subtract => left - right,
            Self::Multiply => left * right,
            Self::Divide if right == 0.0 => return Err(BlockError::new("division by zero")),
            Self::Divide => left / right,
        };
        if result.is_finite() {
            Ok(result)
        } else {
            Err(BlockError::new("non-finite arithmetic result"))
        }
    }
}

impl Function {
    pub(crate) fn evaluate(self, stack: &mut Vec<f64>) -> Result<f64, BlockError> {
        let right = if self.arity() == 2 {
            stack.pop().expect("second argument")
        } else {
            0.0
        };
        let left = stack.pop().expect("first argument");
        self.apply(left, right)
            .map_err(|reason| BlockError::new(format!("{}: {reason}", self.name())))
    }
}

fn symbols(definition: &Definition) -> Result<BTreeMap<&str, Operand>, BlockError> {
    let declarations = definition
        .inputs
        .iter()
        .map(|name| (name, Operand::Input))
        .chain(
            definition
                .parameters
                .keys()
                .map(|name| (name, Operand::Parameter)),
        )
        .chain(
            definition
                .initial_state
                .keys()
                .map(|name| (name, Operand::State)),
        );
    let mut symbols = BTreeMap::new();
    for (name, operand) in declarations {
        validate_identifier(name, operand.name())?;
        if let Some(previous) = symbols.insert(name.as_str(), operand) {
            return Err(BlockError::new(format!(
                "ambiguous operand {name:?} is declared as both {} and {}",
                previous.name(),
                operand.name()
            )));
        }
    }
    for name in &definition.outputs {
        validate_identifier(name, "output")?;
    }
    Ok(symbols)
}

fn validate_identifier(name: &str, kind: &str) -> Result<(), BlockError> {
    let mut bytes = name.bytes();
    if bytes.next().is_some_and(identifier_start) && bytes.all(identifier_continue) {
        Ok(())
    } else {
        Err(BlockError::new(format!(
            "invalid {kind} identifier {name:?}"
        )))
    }
}

fn require_assignments<'a>(
    context: &str,
    target: &str,
    names: impl IntoIterator<Item = &'a String>,
    expressions: &BTreeMap<String, Expression>,
) -> Result<(), BlockError> {
    for name in names {
        if !expressions.contains_key(name) {
            return Err(BlockError::new(format!(
                "{context}: missing assignment for {target} {name:?}"
            )));
        }
    }
    Ok(())
}

fn compile_line(
    line: &str,
    line_number: usize,
    definition: &Definition,
    symbols: &BTreeMap<&str, Operand>,
    outputs: &mut BTreeMap<String, Expression>,
    derivatives: &mut BTreeMap<String, Expression>,
) -> Result<(), BlockError> {
    let mut parser = Parser {
        line,
        position: 0,
        function: None,
        symbols,
        expression: Expression {
            line: line_number,
            instructions: Vec::new(),
            inputs: BTreeSet::new(),
        },
    };
    let name = parser.identifier()?;
    let target = if parser.take(b'\'') {
        Target::Derivative
    } else {
        Target::Output
    };
    parser.expect(b'=')?;
    let declared = match target {
        Target::Output => definition.outputs.contains(name),
        Target::Derivative => definition.initial_state.contains_key(name),
    };
    if !declared {
        return Err(BlockError::new(format!("undeclared {target} {name:?}")));
    }
    let expressions = match target {
        Target::Output => outputs,
        Target::Derivative => derivatives,
    };
    if let Some(previous) = expressions.get(name) {
        return Err(BlockError::new(format!(
            "duplicate assignment for {target} {name:?}, first assigned on line {}",
            previous.line
        )));
    }
    parser.parse_expression(1, 0)?;
    if parser.peek().is_some() {
        return Err(parser.error("unexpected text after expression"));
    }
    expressions.insert(name.into(), parser.expression);
    Ok(())
}

// Unary signs, parentheses and calls share the bound. Flat operator chains are iterative.
const MAX_NESTING: usize = 128;

struct Parser<'a> {
    line: &'a str,
    position: usize,
    function: Option<&'a str>,
    symbols: &'a BTreeMap<&'a str, Operand>,
    expression: Expression,
}

impl<'a> Parser<'a> {
    fn parse_expression(&mut self, minimum_precedence: u8, depth: usize) -> Result<(), BlockError> {
        self.atom(depth)?;
        while let Some(operator) = self.binary_operator() {
            let precedence = operator.precedence();
            if precedence < minimum_precedence {
                break;
            }
            self.position += 1;
            self.parse_expression(precedence + 1, depth)?;
            self.expression
                .instructions
                .push(Instruction::Binary(operator));
        }
        Ok(())
    }

    fn atom(&mut self, depth: usize) -> Result<(), BlockError> {
        if depth > MAX_NESTING {
            return Err(self.error(format_args!(
                "expression nesting exceeds {MAX_NESTING} levels"
            )));
        }
        match self.peek() {
            Some(b'+') => {
                self.position += 1;
                self.atom(depth + 1)?;
            }
            Some(b'-') => {
                self.position += 1;
                self.atom(depth + 1)?;
                self.expression.instructions.push(Instruction::Negate);
            }
            Some(b'(') => {
                self.position += 1;
                self.parse_expression(1, depth + 1)?;
                self.expect(b')')?;
            }
            Some(byte) if identifier_start(byte) => {
                let start = self.position;
                let name = self.identifier()?;
                if self.take(b'(') {
                    return self.call(name, start, depth);
                }
                let operand = self.symbols.get(name).ok_or_else(|| {
                    self.error_at(start, format_args!("unknown operand {name:?}"))
                })?;
                if let Operand::Input = operand {
                    self.expression.inputs.insert(name.into());
                }
                self.expression
                    .instructions
                    .push(Instruction::Read(*operand, name.into()));
            }
            Some(b'0'..=b'9' | b'.') => {
                let number = self.number()?;
                self.expression
                    .instructions
                    .push(Instruction::Literal(number));
            }
            _ => return Err(self.error("expected an operand")),
        }
        Ok(())
    }

    fn call(&mut self, name: &'a str, start: usize, depth: usize) -> Result<(), BlockError> {
        let function = Function::from_name(name)
            .ok_or_else(|| error_at(start, format_args!("unknown function {name:?}")))?;
        let enclosing = self.function.replace(name);
        let arguments = self.arguments(depth + 1);
        self.function = enclosing;
        let arguments = arguments?;
        if arguments != function.arity() {
            let arity = function.arity();
            let noun = if arity == 1 { "argument" } else { "arguments" };
            return Err(error_at(
                start,
                format_args!("function {name:?} expects {arity} {noun}, got {arguments}"),
            ));
        }
        self.expression
            .instructions
            .push(Instruction::Call(function));
        Ok(())
    }

    fn arguments(&mut self, depth: usize) -> Result<usize, BlockError> {
        let mut count = 0;
        if !self.take(b')') {
            loop {
                self.parse_expression(1, depth)?;
                count += 1;
                if self.take(b')') {
                    break;
                }
                if !self.take(b',') {
                    return Err(self.error("expected ',' or ')' after argument"));
                }
            }
        }
        Ok(count)
    }

    fn binary_operator(&mut self) -> Option<Binary> {
        match self.peek()? {
            b'+' => Some(Binary::Add),
            b'-' => Some(Binary::Subtract),
            b'*' => Some(Binary::Multiply),
            b'/' => Some(Binary::Divide),
            _ => None,
        }
    }

    fn identifier(&mut self) -> Result<&'a str, BlockError> {
        if !self.peek().is_some_and(identifier_start) {
            return Err(self.error("expected an identifier"));
        }
        let start = self.position;
        self.position += 1;
        self.advance_while(identifier_continue);
        Ok(&self.line[start..self.position])
    }

    fn number(&mut self) -> Result<f64, BlockError> {
        let start = self.position;
        self.advance_while(|byte| byte.is_ascii_digit());
        if self.byte() == Some(b'.') {
            self.position += 1;
            self.advance_while(|byte| byte.is_ascii_digit());
        }
        if matches!(self.byte(), Some(b'e' | b'E')) {
            self.position += 1;
            if matches!(self.byte(), Some(b'+' | b'-')) {
                self.position += 1;
            }
            self.advance_while(|byte| byte.is_ascii_digit());
        }
        let literal = &self.line[start..self.position];
        match literal.parse::<f64>() {
            Ok(number) if number.is_finite() => Ok(number),
            _ => Err(self.error_at(
                start,
                format_args!("invalid finite decimal literal {literal:?}"),
            )),
        }
    }

    fn expect(&mut self, byte: u8) -> Result<(), BlockError> {
        if self.take(byte) {
            Ok(())
        } else {
            Err(self.error(format_args!("expected {:?}", char::from(byte))))
        }
    }

    fn take(&mut self, byte: u8) -> bool {
        if self.peek() == Some(byte) {
            self.position += 1;
            true
        } else {
            false
        }
    }

    fn peek(&mut self) -> Option<u8> {
        self.advance_while(|byte| byte.is_ascii_whitespace());
        self.byte()
    }

    fn byte(&self) -> Option<u8> {
        self.line.as_bytes().get(self.position).copied()
    }

    fn advance_while(&mut self, condition: impl Fn(u8) -> bool) {
        while self.byte().is_some_and(&condition) {
            self.position += 1;
        }
    }

    fn error(&self, message: impl fmt::Display) -> BlockError {
        self.error_at(self.position, message)
    }

    fn error_at(&self, position: usize, message: impl fmt::Display) -> BlockError {
        match self.function {
            Some(function) => error_at(position, format_args!("function {function:?}: {message}")),
            None => error_at(position, message),
        }
    }
}

fn error_at(position: usize, message: impl fmt::Display) -> BlockError {
    BlockError::new(format!("column {}: {message}", position + 1))
}

fn identifier_start(byte: u8) -> bool {
    byte.is_ascii_alphabetic() || byte == b'_'
}

fn identifier_continue(byte: u8) -> bool {
    identifier_start(byte) || byte.is_ascii_digit()
}

fn contextual(context: &str, error: BlockError) -> BlockError {
    BlockError::new(format!("{context}: {error}"))
}
