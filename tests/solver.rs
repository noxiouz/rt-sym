use rt_sym::blocks::BlockError;
use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::solver::{advance, DerivativeEvaluator, ForwardEuler, Stepper};
use rt_sym::Document;
use serde_json::{json, Value};

fn equation(states: Value, source: &str) -> Value {
    json!({
        "kind": "equation", "source": source,
        "inputs": [], "outputs": [], "parameters": {}, "initial_state": states
    })
}

fn builtin(operation: &str, inputs: &[&str], parameters: Value, states: Value) -> Value {
    json!({
        "kind": "built_in", "operation": operation, "inputs": inputs, "outputs": ["y"],
        "parameters": parameters, "initial_state": states
    })
}

fn instance(definition: &str) -> Value {
    json!({"definition": definition, "parameters": {}, "initial_state": {}})
}

fn wire(source: &str, destination: &str) -> Value {
    json!({
        "source": {"instance": source, "port": "y"},
        "destination": {"instance": destination, "port": "u"}
    })
}

fn diagram(definitions: Value, instances: Value, connections: Vec<Value>) -> CompiledDiagram {
    let model = json!({
        "version": 1, "definitions": definitions,
        "root": {"instances": instances, "connections": connections}
    });
    CompiledDiagram::compile(&Document::from_json(&model.to_string()).unwrap()).unwrap()
}

fn coupled_diagram() -> CompiledDiagram {
    diagram(
        json!({"coupled": equation(json!({"x": 1, "y": 2}), "x'=y\ny'=x")}),
        json!({"coupled": instance("coupled")}),
        vec![],
    )
}

fn start(diagram: &mut CompiledDiagram, time: f64) -> Vec<f64> {
    let initial = diagram.initial_state().to_vec();
    diagram.restart(time, &initial).unwrap();
    initial
}

fn approximately(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "{actual} != {expected} within {tolerance}"
    );
}

#[test]
fn euler_advances_a_coupled_state_from_one_snapshot() {
    let mut diagram = coupled_diagram();
    let initial = start(&mut diagram, 0.);
    let accepted = advance(&mut diagram, &ForwardEuler, 0., &initial, 0.1).unwrap();
    assert_eq!(initial, [1., 2.]);
    assert_eq!(accepted.time, 0.1);
    approximately(accepted.state[0], 1.2, 1e-12);
    approximately(accepted.state[1], 2.1, 1e-12);
    approximately(accepted.snapshot.derivatives[0], 2.1, 1e-12);
    approximately(accepted.snapshot.derivatives[1], 1.2, 1e-12);
}

#[test]
fn euler_integrates_the_constant_two_to_six() {
    let mut diagram = diagram(
        json!({
            "constant": builtin("constant", &[], json!({"value": 2}), json!({})),
            "integrator": builtin("integrator", &["u"], json!({}), json!({"x": 0}))
        }),
        json!({"constant": instance("constant"), "integrator": instance("integrator")}),
        vec![wire("constant", "integrator")],
    );
    let mut state = start(&mut diagram, 0.);
    let mut time = 0.;
    for _ in 0..3000 {
        let accepted = advance(&mut diagram, &ForwardEuler, time, &state, 0.001).unwrap();
        state = accepted.state;
        time = accepted.time;
    }
    approximately(time, 3., 1e-12);
    approximately(state[0], 6., 1e-6);
}

struct Midpoint;

impl Stepper for Midpoint {
    fn step(
        &self,
        derivatives: &DerivativeEvaluator<'_>,
        time: f64,
        state: &[f64],
        h: f64,
    ) -> Result<Vec<f64>, BlockError> {
        let old_rates = derivatives(time, state)?;
        let midpoint: Vec<_> = state
            .iter()
            .zip(old_rates)
            .map(|(value, rate)| value + h * rate / 2.)
            .collect();
        let midpoint_rates = derivatives(time + h / 2., &midpoint)?;
        Ok(state
            .iter()
            .zip(midpoint_rates)
            .map(|(value, rate)| value + h * rate)
            .collect())
    }
}

#[test]
fn another_stepper_uses_the_same_compiled_diagram_and_runs_a_trial() {
    let mut diagram = coupled_diagram();
    let initial = start(&mut diagram, 0.);
    let euler = advance(&mut diagram, &ForwardEuler, 0., &initial, 0.1).unwrap();
    diagram.restart(0., &initial).unwrap();
    let alternative: &dyn Stepper = &Midpoint;
    let midpoint = advance(&mut diagram, alternative, 0., &initial, 0.1).unwrap();
    approximately(midpoint.state[0], 1.205, 1e-12);
    approximately(midpoint.state[1], 2.11, 1e-12);
    assert_ne!(midpoint.state, euler.state);
}

struct BadCandidate(Vec<f64>);

impl Stepper for BadCandidate {
    fn step(
        &self,
        _derivatives: &DerivativeEvaluator<'_>,
        _time: f64,
        _state: &[f64],
        _step_size: f64,
    ) -> Result<Vec<f64>, BlockError> {
        Ok(self.0.clone())
    }
}

#[test]
fn reject_invalid_clock_current_state_and_candidate_state() {
    let mut diagram = coupled_diagram();
    let initial = start(&mut diagram, 0.);
    for (time, step, reason) in [
        (f64::NAN, 1., "start time"),
        (f64::INFINITY, 1., "start time"),
        (0., 0., "step size"),
        (0., -1., "step size"),
        (0., f64::NAN, "step size"),
        (0., f64::INFINITY, "step size"),
        (f64::MAX, f64::MAX, "cannot advance"),
        (2_f64.powi(53), 0.5, "cannot advance"),
    ] {
        let error = advance(&mut diagram, &ForwardEuler, time, &initial, step).unwrap_err();
        assert!(error.to_string().contains(reason), "{error}");
    }
    let wrong_size = advance(&mut diagram, &ForwardEuler, 0., &[1.], 1.).unwrap_err();
    assert!(wrong_size
        .to_string()
        .contains("expected 2 current state values"));
    let nonfinite = advance(&mut diagram, &ForwardEuler, 0., &[f64::NAN, 2.], 1.).unwrap_err();
    assert!(nonfinite
        .to_string()
        .contains("non-finite current state value"));
    for (candidate, reason) in [
        (vec![0.], "expected 2 candidate state values"),
        (vec![1., f64::INFINITY], "non-finite candidate state value"),
    ] {
        let error = advance(&mut diagram, &BadCandidate(candidate), 0., &initial, 1.).unwrap_err();
        assert!(error.to_string().contains(reason), "{error}");
    }
    let overflow = advance(&mut diagram, &ForwardEuler, 0., &[1., 2.], f64::MAX).unwrap_err();
    assert!(overflow
        .to_string()
        .contains("non-finite candidate state value"));
    assert_eq!(
        diagram.evaluate(0., &initial).unwrap().derivatives,
        [2., 1.]
    );
}

struct FixedAfterTrial;

impl Stepper for FixedAfterTrial {
    fn step(
        &self,
        derivatives: &DerivativeEvaluator<'_>,
        time: f64,
        state: &[f64],
        step_size: f64,
    ) -> Result<Vec<f64>, BlockError> {
        derivatives(time + step_size / 2., state)?;
        Ok(state.to_vec())
    }
}

#[test]
fn failed_endpoint_and_intermediate_trial_preserve_history_until_retry() {
    let mut diagram = diagram(
        json!({
            "guard": equation(json!({"x": 1}), "x'=-1/x"),
            "step": builtin("step", &[], json!({"time": 0.25, "before": 0, "after": 1}), json!({})),
            "rate": builtin("differentiator", &["u"], json!({}), json!({}))
        }),
        json!({"guard": instance("guard"), "step": instance("step"), "rate": instance("rate")}),
        vec![wire("step", "rate")],
    );
    let initial = start(&mut diagram, 0.);
    let rate = QualifiedName {
        instance: vec!["rate".into()],
        member: "y".into(),
    };
    assert_eq!(diagram.evaluate(0., &initial).unwrap().signals[&rate], 0.);
    let rejected = advance(&mut diagram, &ForwardEuler, 0., &initial, 1.).unwrap_err();
    assert!(
        rejected.to_string().contains("division by zero"),
        "{rejected}"
    );
    assert_eq!(initial, [1.]);

    let retry = advance(&mut diagram, &FixedAfterTrial, 0., &initial, 0.5).unwrap();
    // The trial occurs exactly at the step source's jump. Only the endpoint commits it.
    assert_eq!(retry.time, 0.5);
    assert_eq!(retry.snapshot.signals[&rate], 2.);
    let frozen = diagram.evaluate(retry.time, &retry.state).unwrap();
    assert_eq!(frozen.signals[&rate], 2.);
    let next = advance(&mut diagram, &ForwardEuler, retry.time, &retry.state, 0.25).unwrap();
    assert_eq!(next.state, [0.75]);
    assert_eq!(next.snapshot.signals[&rate], 0.);
}

#[test]
fn steppers_use_elapsed_time_at_the_representable_endpoint() {
    use std::cell::Cell;

    struct RecordEuler(Cell<Option<f64>>);

    impl Stepper for RecordEuler {
        fn step(
            &self,
            derivatives: &DerivativeEvaluator<'_>,
            time: f64,
            state: &[f64],
            elapsed: f64,
        ) -> Result<Vec<f64>, BlockError> {
            self.0.set(Some(elapsed));
            ForwardEuler.step(derivatives, time, state, elapsed)
        }
    }

    let mut diagram = diagram(
        json!({"linear": equation(json!({"x": 0}), "x'=1")}),
        json!({"linear": instance("linear")}),
        vec![],
    );
    let time = 2_f64.powi(53);
    let initial = start(&mut diagram, time);
    let recording = RecordEuler(Cell::new(None));
    let stagnant = advance(&mut diagram, &recording, time, &initial, 1.).unwrap_err();
    assert!(stagnant.to_string().contains("cannot advance"));
    assert_eq!(recording.0.get(), None);

    let accepted = advance(&mut diagram, &recording, time, &initial, 1.5).unwrap();
    assert_eq!(accepted.time, time + 2.);
    assert_eq!(accepted.state, [2.]);
    assert_eq!(recording.0.get(), Some(2.));
}
