use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::run::Run;
use rt_sym::solver::{ForwardEuler, RungeKutta4, Stepper};
use rt_sym::Document;
use serde_json::{json, Value};

fn builtin(operation: &str, inputs: &[&str], parameters: Value, states: Value) -> Value {
    json!({"kind":"built_in","operation":operation,"inputs":inputs,"outputs":["y"],
        "parameters":parameters,"initial_state":states})
}

fn equation(source: &str, inputs: &[&str], parameters: Value, states: Value) -> Value {
    json!({"kind":"equation","source":source,"inputs":inputs,"outputs":["y"],
        "parameters":parameters,"initial_state":states})
}

fn instance(definition: &str) -> Value {
    json!({"definition":definition,"parameters":{},"initial_state":{}})
}

fn endpoint(instance: &str, port: &str) -> Value {
    json!({"instance":instance,"port":port})
}

fn wire(source: &str, member: &str, destination: &str, port: &str) -> Value {
    json!({"source":endpoint(source,member), "destination":endpoint(destination,port)})
}

fn graph(instances: Value, connections: Vec<Value>) -> Value {
    json!({"instances":instances,"connections":connections})
}

fn diagram(definitions: Value, root: Value) -> CompiledDiagram {
    let source = json!({"version":1,"definitions":definitions,"root":root}).to_string();
    CompiledDiagram::compile(&Document::from_json(&source).unwrap()).unwrap()
}

fn name(path: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path.iter().map(|value| (*value).into()).collect(),
        member: member.into(),
    }
}

fn set(run: &mut Run<impl Stepper>, path: &[&str], frozen: bool) {
    run.set_frozen(&name(path, "").instance, frozen).unwrap();
}

fn value(run: &Run<impl Stepper>, path: &[&str], member: &str) -> f64 {
    run.observation().signals[&name(path, member)]
}

fn advance<S: Stepper>(run: &mut Run<S>, count: usize) {
    for _ in 0..count {
        run.step().unwrap();
    }
}

fn reused_aliases<S: Stepper>(solver: S) {
    let branch = json!({
        "kind":"subsystem","inputs":[],"outputs":["measure"],"parameters":{},"initial_state":{},
        "graph":graph(json!({"one":instance("one"),"integral [leaf]":instance("integrator")}),
            vec![wire("one","y","integral [leaf]","u")]),
        "bindings":{"inputs":{},"outputs":{"measure":endpoint("integral [leaf]","y")}}
    });
    let mux = json!({"kind":"built_in","operation":"mux","inputs":["u1","u2"],
        "outputs":["y"],"parameters":{},"initial_state":{}});
    let model = diagram(
        json!({"one":builtin("constant",&[],json!({"value":1}),json!({})),
            "integrator":builtin("integrator",&["u"],json!({}),json!({"x":0})), "branch":branch,"mux":mux}),
        graph(
            json!({"axis / A":instance("branch"),"axis.B":instance("branch"),"pair":instance("mux")}),
            vec![
                wire("axis / A", "measure", "pair", "u1"),
                wire("axis.B", "measure", "pair", "u2"),
            ],
        ),
    );
    let mut run = Run::new(model, solver, 0.25).unwrap();
    advance(&mut run, 2);
    set(&mut run, &["axis / A"], true);
    set(&mut run, &["axis / A"], true);
    assert_eq!(run.frozen_paths(), &[vec![String::from("axis / A")]]);
    for desired in [true, false] {
        assert!(run
            .set_frozen(&name(&["axis / A", "one"], "").instance, desired)
            .unwrap_err()
            .to_string()
            .contains("overlaps"));
    }
    advance(&mut run, 2);
    let left = run
        .state_slot(&name(&["axis / A", "integral [leaf]"], "x"))
        .unwrap();
    let right = run
        .state_slot(&name(&["axis.B", "integral [leaf]"], "x"))
        .unwrap();
    assert_eq!(run.time(), 1.0);
    assert_eq!([run.state()[left], run.state()[right]], [0.5, 1.0]);
    assert_eq!(
        [
            value(&run, &["axis / A"], "measure"),
            value(&run, &["axis.B"], "measure")
        ],
        [0.5, 1.0]
    );
    assert_eq!(
        [
            value(&run, &["pair"], "y[1]"),
            value(&run, &["pair"], "y[2]")
        ],
        [0.5, 1.0]
    );
    assert_eq!(run.observation().derivatives[left], 0.0);
    run.pause();
    assert!(run
        .edit_parameter(&name(&["axis / A", "one"], "value"), 3.0)
        .unwrap_err()
        .to_string()
        .contains("unfreeze"));
    assert!(run.set_frozen(&[String::from("axis /")], true).is_err());
    set(&mut run, &["axis / A"], false);
    assert!(run.frozen_paths().is_empty());
    assert_eq!(run.trace().len(), 5);
    run.resume();
    advance(&mut run, 1);
    assert_eq!([run.state()[left], run.state()[right]], [0.75, 1.25]);
    assert_eq!(
        run.trace().last().unwrap().snapshot.signals[&name(&["axis / A"], "measure")],
        0.75
    );
    run.restart().unwrap();
    assert_eq!(run.trace_generation(), 1);
    assert_eq!(run.state(), [0.0, 0.0]);
}

#[test]
fn frozen_subtree_holds_one_occurrence_state_aliases_and_vector_lanes() {
    reused_aliases(ForwardEuler);
    reused_aliases(RungeKutta4);
}

fn clocks<S: Stepper>(solver: S) {
    let twice = graph(
        json!({"first":instance("sine"),"second":instance("sine")}),
        vec![],
    );
    let subsystem = json!({"kind":"subsystem","inputs":[],"outputs":["a","b"],
        "parameters":{},"initial_state":{},"graph":twice,
        "bindings":{"inputs":{},"outputs":{"a":endpoint("first","y"),"b":endpoint("second","y")}}});
    let model = diagram(
        json!({"pair":subsystem,
        "sine":builtin("sine",&[],json!({"amplitude":1,"frequency":1,"phase":0,"offset":0}),json!({}))}),
        graph(json!({"timers":instance("pair")}), vec![]),
    );
    let mut run = Run::new(model, solver, 0.125).unwrap();
    advance(&mut run, 2);
    set(&mut run, &["timers", "first"], true);
    advance(&mut run, 4);
    assert_eq!(run.time(), 0.75);
    set(&mut run, &["timers", "first"], false);
    assert_eq!(
        [value(&run, &["timers"], "a"), value(&run, &["timers"], "b")],
        [1.0, -1.0]
    );
    advance(&mut run, 1);
    let half = std::f64::consts::FRAC_1_SQRT_2;
    let phases = |run: &Run<S>| [value(run, &["timers"], "a"), value(run, &["timers"], "b")];
    let first = phases(&run);
    assert!((first[0] - half).abs() < 1e-15 && (first[1] + half).abs() < 1e-15);
    set(&mut run, &["timers"], true);
    advance(&mut run, 2);
    set(&mut run, &["timers"], false);
    assert_eq!(phases(&run), first);
    advance(&mut run, 2);
    assert_eq!(run.time(), 1.375);
    let shifted = phases(&run);
    assert!((shifted[0] + half).abs() < 1e-15 && (shifted[1] - half).abs() < 1e-15);
}

#[test]
fn freezing_a_parent_preserves_distinct_child_clocks() {
    clocks(ForwardEuler);
    clocks(RungeKutta4);
}

fn sampled<S: Stepper>(solver: S, step: f64) {
    let model = diagram(
        json!({
            "ramp":equation("x' = 1\ny = x",&[],json!({}),json!({"x":0})),
            "guard":equation("y = 1 / (limit - u)",&["u"],json!({"limit":2}),json!({})),
            "unit":builtin("unit_delay",&["u"],json!({"initial":0}),json!({})),
            "transport":builtin("transport_delay",&["u"],json!({"delay":step,"initial":0}),json!({})),
            "diff":builtin("differentiator",&["u"],json!({}),json!({}))
        }),
        graph(
            json!({"ramp":instance("ramp"),"guard":instance("guard"),
            "unit":instance("unit"),"delay":instance("transport"),"rate":instance("diff")}),
            ["guard", "unit", "delay", "rate"]
                .into_iter()
                .map(|block| wire("ramp", "y", block, "u"))
                .collect(),
        ),
    );
    let mut run = Run::new(model, solver, step).unwrap();
    advance(&mut run, 1);
    let sampled = |run: &Run<S>| ["unit", "delay", "rate"].map(|block| value(run, &[block], "y"));
    let initial = sampled(&run);
    let first_input = value(&run, &["ramp"], "y");
    assert_eq!(&initial[..2], &[0.0, 0.0]);
    assert!((initial[2] - 1.0).abs() < 1e-15);
    for block in ["unit", "delay", "rate"] {
        set(&mut run, &[block], true);
    }
    advance(&mut run, 2);
    assert_eq!(sampled(&run), initial);
    for block in ["unit", "delay", "rate"] {
        set(&mut run, &[block], false);
    }
    assert_eq!(sampled(&run), initial);
    if step == 0.25 {
        run.pause();
        let limit = name(&["guard"], "limit");
        run.edit_parameter(&limit, 1.0).unwrap();
        run.resume();
        assert!(run
            .step()
            .unwrap_err()
            .to_string()
            .contains("division by zero"));
        assert_eq!(run.time(), 0.75);
        assert_eq!(sampled(&run), initial);
        assert_eq!(run.trace().len(), 4);
        run.pause();
        run.edit_parameter(&limit, 2.0).unwrap();
        run.resume();
    }
    advance(&mut run, 1);
    let [unit, delay, rate] = sampled(&run);
    assert_eq!([unit, delay], [first_input; 2]);
    if step == 0.25 {
        assert_eq!(rate, 3.0);
    } else {
        let limit = name(&["guard"], "limit");
        run.pause();
        run.edit_parameter(&limit, 100.0).unwrap();
        run.resume();
        for _ in 0..48 {
            let previous = value(&run, &["ramp"], "y");
            advance(&mut run, 1);
            assert_eq!(value(&run, &["delay"], "y"), previous);
        }
    }
}

#[test]
fn sampled_histories_stop_and_decimal_delay_remains_causal_on_retry() {
    for step in [0.25, 0.1] {
        sampled(ForwardEuler, step);
        sampled(RungeKutta4, step);
    }
}

fn integrator() -> CompiledDiagram {
    diagram(
        json!({"integrator":equation("x' = 1\ny = x",&[],json!({}),json!({"x":0}))}),
        graph(json!({"clock":instance("integrator")}), vec![]),
    )
}

fn local_width<S: Stepper + Copy>(solver: S) {
    let mut reference = Run::new(integrator(), solver, 0.1).unwrap();
    advance(&mut reference, 1);
    let mut run = Run::new(integrator(), solver, 0.1).unwrap();
    set(&mut run, &["clock"], true);
    advance(&mut run, 2);
    set(&mut run, &["clock"], false);
    advance(&mut run, 1);
    assert_eq!(run.time(), 0.30000000000000004);
    assert_eq!(run.state(), reference.state());
    assert_eq!(run.observation().derivatives, [1.0]);
}

#[test]
fn active_shifted_states_use_their_represented_local_step_width() {
    local_width(ForwardEuler);
    local_width(RungeKutta4);
}

#[test]
fn invalid_thaw_and_restart_keep_all_held_values_and_the_accepted_trace() {
    let model = diagram(
        json!({"source":builtin("constant",&[],json!({"value":1}),json!({})),
            "guard":equation("y = 1 / u",&["u"],json!({}),json!({}))}),
        graph(
            json!({"s":instance("source"),"guard":instance("guard")}),
            vec![wire("s", "y", "guard", "u")],
        ),
    );
    let mut run = Run::new(model, RungeKutta4, 0.25).unwrap();
    advance(&mut run, 1);
    run.pause();
    set(&mut run, &["guard"], true);
    run.edit_parameter(&name(&["s"], "value"), 0.0).unwrap();
    let guard = name(&["guard"], "");
    for error in [
        run.set_frozen(&guard.instance, false).unwrap_err(),
        run.restart().unwrap_err(),
    ] {
        assert!(error.to_string().contains("division by zero"));
    }
    assert_eq!(run.time(), 0.25);
    assert_eq!(run.trace_generation(), 0);
    assert_eq!(run.trace().len(), 2);
    assert_eq!(value(&run, &["s"], "y"), 0.0);
    assert_eq!(value(&run, &["guard"], "y"), 1.0);
    assert_eq!(run.frozen_paths(), &[guard.instance]);
    run.edit_parameter(&name(&["s"], "value"), 2.0).unwrap();
    set(&mut run, &["guard"], false);
    assert_eq!(value(&run, &["guard"], "y"), 0.5);
    assert_eq!(
        run.trace().last().unwrap().snapshot.signals[&name(&["guard"], "y")],
        1.0
    );
    set(&mut run, &["guard"], true);
    run.restart().unwrap();
    assert_eq!(run.trace_generation(), 1);
    assert_eq!(run.trace().len(), 1);
    assert!(run.frozen_paths().is_empty());
}
