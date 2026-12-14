use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::run::CompactRun;
use rt_sym::solver::{AdaptiveOptions, ForwardEuler, RungeKutta4, Stepper};
use rt_sym::Document;
use serde_json::{json, Value};

struct Model(Value);

impl Model {
    fn new() -> Self {
        Self(json!({"version":1,"definitions":{},"root":{"instances":{},"connections":[]}}))
    }

    fn block(&mut self, name: &str, definition: Value) {
        self.0["definitions"][name] = definition;
        self.0["root"]["instances"][name] =
            json!({"definition":name,"parameters":{},"initial_state":{}});
    }

    fn builtin(&mut self, name: &str, operation: &str, inputs: &[&str], params: Value) {
        self.block(
            name,
            json!({
                "kind":"built_in","operation":operation,"inputs":inputs,"outputs":["y"],
                "parameters":params,"initial_state":{}
            }),
        );
    }

    fn equation(&mut self, name: &str, inputs: &[&str], initial: Value, source: &str) {
        self.block(
            name,
            json!({
                "kind":"equation","source":source,"inputs":inputs,"outputs":["y"],
                "parameters":{},"initial_state":initial
            }),
        );
    }

    fn relay(&mut self, name: &str, input: &str, lower: f64, upper: f64) {
        self.builtin(
            name,
            "hysteresis_relay",
            &["u"],
            json!({"lower":lower,"upper":upper,"initial":0}),
        );
        self.connect(input, name, "u");
    }

    fn step(&mut self, name: &str, time: f64, after: f64) {
        self.builtin(
            name,
            "step",
            &[],
            json!({"time":time,"before":0,"after":after}),
        );
    }

    fn connect(&mut self, from: &str, to: &str, input: &str) {
        self.0["root"]["connections"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "source":{"instance":from,"port":"y"},"destination":{"instance":to,"port":input}
            }));
    }

    fn compile(&self) -> CompiledDiagram {
        CompiledDiagram::compile(&Document::from_json(&self.0.to_string()).unwrap()).unwrap()
    }
}

#[derive(Clone, Copy)]
enum Solver {
    Euler,
    Rk4,
}

impl Stepper for Solver {
    fn step(
        &self,
        derivatives: &rt_sym::solver::DerivativeEvaluator<'_>,
        time: f64,
        state: &[f64],
        elapsed: f64,
    ) -> Result<Vec<f64>, rt_sym::blocks::BlockError> {
        match self {
            Self::Euler => ForwardEuler.step(derivatives, time, state, elapsed),
            Self::Rk4 => RungeKutta4.step(derivatives, time, state, elapsed),
        }
    }

    fn step_to(
        &self,
        derivatives: &rt_sym::solver::DerivativeEvaluator<'_>,
        time: f64,
        state: &[f64],
        elapsed: f64,
        end: f64,
    ) -> Result<Vec<f64>, rt_sym::blocks::BlockError> {
        match self {
            Self::Euler => ForwardEuler.step_to(derivatives, time, state, elapsed, end),
            Self::Rk4 => RungeKutta4.step_to(derivatives, time, state, elapsed, end),
        }
    }

    fn supports_block_clocks(&self) -> bool {
        true
    }

    fn step_with_clocks(
        &self,
        derivatives: &rt_sym::solver::ClockedEvaluator<'_>,
        state: &[f64],
        widths: &[f64],
    ) -> Result<Vec<f64>, rt_sym::blocks::BlockError> {
        match self {
            Self::Euler => ForwardEuler.step_with_clocks(derivatives, state, widths),
            Self::Rk4 => RungeKutta4.step_with_clocks(derivatives, state, widths),
        }
    }
}

fn name(instance: &str, member: &str) -> QualifiedName {
    QualifiedName {
        instance: vec![instance.into()],
        member: member.into(),
    }
}

fn read(run: &CompactRun<impl Stepper>, instance: &str) -> f64 {
    run.observation()[run.names().signals[&name(instance, "y")]]
}

fn close(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "{actual} should be within {tolerance} of {expected}"
    );
}

fn options(width: f64, abs_tol: f64) -> AdaptiveOptions {
    AdaptiveOptions {
        min_step: width,
        max_step: width,
        abs_tol,
        rel_tol: 0.,
    }
}

fn ramp_guard() -> Model {
    let mut model = Model::new();
    model.equation("ramp", &[], json!({"x":0}), "x' = 1\ny = x");
    model.relay("relay", "ramp", -1., 0.375);
    model.equation("response", &["u"], json!({"x":0}), "x' = u\ny = x");
    model.connect("relay", "response", "u");
    model
}

#[test]
fn locates_earliest_relay_boundaries_and_samples_each_history_once() {
    let mut model = ramp_guard();
    model.relay("same", "ramp", -1., 0.375);
    model.relay("later", "ramp", -1., 0.625);
    model.builtin("previous", "unit_delay", &["u"], json!({"initial":0}));
    model.equation("square", &["u"], json!({}), "y = u*u");
    model.builtin("rate", "differentiator", &["u"], json!({}));
    model.connect("ramp", "previous", "u");
    model.connect("ramp", "square", "u");
    model.connect("square", "rate", "u");
    for (solver, adaptive) in [
        (Solver::Euler, None),
        (Solver::Rk4, None),
        (Solver::Rk4, Some(options(1., 1e-6))),
    ] {
        let mut run = CompactRun::new_event_compact(model.compile(), solver, 1., adaptive).unwrap();
        run.step().unwrap();
        close(run.time(), 0.375, 1e-9);
        close(read(&run, "ramp"), 0.375, 1e-9);
        assert_eq!(
            [
                read(&run, "relay"),
                read(&run, "same"),
                read(&run, "later"),
                read(&run, "response"),
                read(&run, "previous")
            ],
            [1., 1., 0., 0., 0.]
        );
        close(read(&run, "rate"), 0.375, 1e-9);
        run.step().unwrap();
        close(run.time(), 0.625, 1e-9);
        assert_eq!(read(&run, "later"), 1.);
        close(read(&run, "previous"), 0.375, 1e-9);
        run.restart().unwrap();
        assert_eq!(run.trace().len(), 1);
        assert_eq!(read(&run, "relay"), 0.);
        run.step().unwrap();
        close(run.time(), 0.375, 1e-9);
    }

    let mut lone = ramp_guard();
    lone.builtin("previous", "unit_delay", &["u"], json!({"initial":0}));
    lone.equation("square", &["u"], json!({}), "y = u*u");
    lone.builtin("rate", "differentiator", &["u"], json!({}));
    lone.connect("ramp", "previous", "u");
    lone.connect("ramp", "square", "u");
    lone.connect("square", "rate", "u");
    for solver in [Solver::Euler, Solver::Rk4] {
        let mut run = CompactRun::new_event_compact(lone.compile(), solver, 1., None).unwrap();
        run.step().unwrap();
        run.step().unwrap();
        assert_eq!(run.time(), 1.375);
        assert_eq!(
            [
                read(&run, "response"),
                read(&run, "previous"),
                read(&run, "rate")
            ],
            [1., 0.375, 1.75]
        );
        let mut plain = CompactRun::new_compact(lone.compile(), solver, 1.).unwrap();
        plain.step().unwrap();
        assert_eq!(plain.time(), 1.);
        assert_eq!(read(&plain, "relay"), 1.);
    }
}

#[test]
fn respects_guard_direction_and_does_not_switch_on_an_unsatisfied_reading() {
    let mut model = Model::new();
    model.equation("falling", &[], json!({"x":0.75}), "x' = -1\ny = x");
    model.relay("relay", "falling", 0.375, 0.625);
    let mut run = CompactRun::new_event_compact(model.compile(), Solver::Rk4, 1., None).unwrap();
    assert_eq!(read(&run, "relay"), 1.);
    run.step().unwrap();
    assert_eq!(run.time(), 0.375);
    assert_eq!(read(&run, "relay"), 0.);

    let mut model = ramp_guard();
    model.0["definitions"]["relay"]["parameters"]["upper"] = json!(0.5);
    let mut run = CompactRun::new_event_compact(
        model.compile(),
        Solver::Euler,
        0.5,
        Some(options(0.5, 1e-6)),
    )
    .unwrap();
    run.step().unwrap();
    assert_eq!(run.time(), 0.5);
    assert!(read(&run, "ramp") < 0.5);
    assert_eq!(read(&run, "relay"), 0.);
    run.step().unwrap();
    assert!(run.time() > 0.5 && run.time() <= 0.500000001);
    assert!(read(&run, "ramp") >= 0.5);
    assert_eq!(read(&run, "relay"), 1.);

    let mut excursion = Model::new();
    excursion.equation("excursion", &[], json!({"x":0}), "x' = 1\ny = 4*x*(1-x)");
    excursion.relay("relay", "excursion", -1., 0.5);
    let mut run =
        CompactRun::new_event_compact(excursion.compile(), Solver::Rk4, 1., None).unwrap();
    run.step().unwrap();
    assert_eq!(run.time(), 1.);
    assert_eq!(read(&run, "relay"), 0.);
}

#[test]
fn exact_step_and_adjacent_hold_boundaries_use_left_rate_and_right_output() {
    let mut model = Model::new();
    model.step("drive", 0.375, 2.);
    model.equation("area", &["u"], json!({"x":0}), "x' = u\ny = x");
    model.connect("drive", "area", "u");
    for solver in [Solver::Euler, Solver::Rk4] {
        let mut run = CompactRun::new_event_compact(model.compile(), solver, 1., None).unwrap();
        run.step().unwrap();
        assert_eq!(run.time(), 0.375);
        assert_eq!([read(&run, "area"), read(&run, "drive")], [0., 2.]);
        run.step().unwrap();
        assert_eq!(run.time(), 1.375);
        assert_eq!([read(&run, "area"), read(&run, "drive")], [2., 2.]);
    }

    let a = 0.375_f64.next_up();
    let b = a.next_up();
    model.step("first boundary", 0.1, 1.);
    model.0["definitions"]["drive"]["operation"] = json!("sampled_signal");
    model.0["definitions"]["drive"]["parameters"] = json!({
        "interpolation":1,"t0":0,"v0":0,"t1":a,"v1":2.0_f64.powi(54),"t2":b,"v2":0
    });
    for (solver, adaptive) in [
        (Solver::Euler, None),
        (Solver::Rk4, None),
        (Solver::Rk4, Some(options(1., 1e-6))),
    ] {
        let mut run = CompactRun::new_event_compact(model.compile(), solver, 1., adaptive).unwrap();
        for stamp in [0.1, a, b] {
            run.step().unwrap();
            assert_eq!(run.time(), stamp);
        }
        assert_eq!(run.trace().len(), 4);
        assert_eq!(read(&run, "drive"), 0.);
        close(read(&run, "area"), 1., 1e-12);
    }
}

#[test]
fn settles_timer_cancellation_before_latching_and_waits_for_thawed_clock() {
    let mut model = Model::new();
    model.step("start", 0.5, 1.);
    model.relay("relay", "start", -1., 1.);
    model.builtin("not", "logic_not", &["u"], json!({}));
    model.connect("relay", "not", "u");
    model.builtin("timer", "on_delay_timer", &["u"], json!({"duration":0.5}));
    model.connect("not", "timer", "u");
    model.builtin("latch", "sr_latch", &["set", "reset"], json!({"initial":0}));
    model.builtin("zero", "constant", &[], json!({"value":0}));
    model.connect("timer", "latch", "set");
    model.connect("zero", "latch", "reset");
    let mut run = CompactRun::new_event_compact(model.compile(), RungeKutta4, 1., None).unwrap();
    run.step().unwrap();
    assert_eq!(run.time(), 0.5);
    assert_eq!(run.trace().len(), 2);
    assert_eq!(
        [
            read(&run, "relay"),
            read(&run, "timer"),
            read(&run, "latch")
        ],
        [1., 0., 0.]
    );

    let mut model = Model::new();
    model.builtin("one", "constant", &[], json!({"value":1}));
    model.builtin("timer", "on_delay_timer", &["u"], json!({"duration":0.5}));
    model.connect("one", "timer", "u");
    let mut run = CompactRun::new_event_compact(model.compile(), RungeKutta4, 1., None).unwrap();
    run.set_frozen(&["timer".into()], true).unwrap();
    run.step().unwrap();
    assert_eq!(run.time(), 1.);
    assert_eq!(read(&run, "timer"), 0.);
    run.set_frozen(&["timer".into()], false).unwrap();
    run.step().unwrap();
    assert_eq!(run.time(), 1.5);
    assert_eq!(read(&run, "timer"), 1.);
}

#[test]
fn checks_adaptive_event_fragments_even_below_minimum() {
    let mut model = Model::new();
    model.step("jump", 0.25, 1.);
    model.equation("decay", &[], json!({"x":1}), "x' = -x\ny = x");
    let mut run =
        CompactRun::new_event_compact(model.compile(), RungeKutta4, 1., Some(options(1., 1e-6)))
            .unwrap();
    run.step().unwrap();
    assert_eq!(run.time(), 0.25);
    close(read(&run, "decay"), 1913981. / 2457600., 1e-12);
    assert_eq!(run.adaptive_status().unwrap().last_step, Some(0.25));

    let mut run =
        CompactRun::new_event_compact(model.compile(), RungeKutta4, 1., Some(options(1., 1e-7)))
            .unwrap();
    let error = run.step().unwrap_err();
    assert!(
        error.to_string().contains("event fragment 0.25 s"),
        "{error}"
    );
    assert_eq!(run.time(), 0.);
    assert_eq!(run.trace().len(), 1);
    assert_eq!(read(&run, "decay"), 1.);
    assert_eq!(read(&run, "jump"), 0.);
}

#[test]
fn failed_settling_trials_and_boundary_edits_leave_no_partial_acceptance() {
    let mut model = Model::new();
    model.step("start", 0.25, 1.);
    model.builtin("latch", "sr_latch", &["set", "reset"], json!({"initial":0}));
    model.equation("state", &["u"], json!({"x":0}), "x' = u\ny = x");
    model.connect("start", "latch", "set");
    model.connect("latch", "latch", "reset");
    model.connect("latch", "state", "u");
    let mut run = CompactRun::new_event_compact(model.compile(), RungeKutta4, 1., None).unwrap();
    let failure = run.step().unwrap_err();
    assert!(failure.to_string().contains("32 rounds"), "{failure}");
    assert_eq!(run.trace().len(), 1);
    assert_eq!(run.time(), 0.);
    assert_eq!(run.state(), &[0.]);
    assert_eq!(read(&run, "latch"), 0.);
    run.pause();
    let failure = run
        .edit_parameter(&name("start", "before"), 0.5)
        .unwrap_err();
    assert!(failure.to_string().contains("Boolean input"), "{failure}");
    assert_eq!(read(&run, "start"), 0.);
    assert_eq!(read(&run, "latch"), 0.);
    run.edit_parameter(&name("start", "after"), 0.).unwrap();
    run.resume();
    run.step().unwrap();
    assert_eq!(run.time(), 1.);
    assert_eq!(read(&run, "latch"), 0.);
    assert_eq!(run.state(), &[0.]);

    let model = ramp_guard();
    let mut run = CompactRun::new_event_compact(model.compile(), RungeKutta4, 1e30, None).unwrap();
    let failure = run.step().unwrap_err();
    assert!(failure.to_string().contains("64 trial solves"), "{failure}");
    assert_eq!(run.trace().len(), 1);
    assert_eq!(run.time(), 0.);
    assert_eq!(run.state(), &[0., 0.]);
}

#[test]
fn closes_thawed_local_jump_at_its_exact_stamp_even_when_global_time_rounds_down() {
    for width in [0.2, 0.4] {
        for operation in ["step", "sampled_signal"] {
            let mut model = Model::new();
            model.step("marker", 1., 1.);
            if operation == "step" {
                model.step("edge", width, 1.);
            } else {
                model.builtin(
                    "edge",
                    operation,
                    &[],
                    json!({
                        "interpolation":1,"t0":0,"v0":0,"t1":width,"v1":1
                    }),
                );
            }
            model.equation("area", &["u"], json!({"x":0}), "x' = u\ny = x");
            model.connect("edge", "area", "u");
            for adaptive in [None, Some(options(width, 1e-6))] {
                let mut run =
                    CompactRun::new_event_compact(model.compile(), RungeKutta4, width, adaptive)
                        .unwrap();
                run.set_frozen(&["edge".into()], true).unwrap();
                while run.time() < 1. {
                    run.step().unwrap();
                }
                assert_eq!(run.time(), 1.);
                run.set_frozen(&["edge".into()], false).unwrap();
                run.step().unwrap();
                assert_eq!(run.time(), 1. + width);
                assert_eq!([read(&run, "edge"), read(&run, "area")], [1., 0.]);
            }
        }
    }
}

#[test]
fn earlier_global_cap_aligns_shifted_sources_that_reach_their_local_jump() {
    for (thaw, local_jump) in [(0.2, 0.5), (0.3, 0.4)] {
        let mut model = Model::new();
        model.step("freeze", 0.1, 1.);
        model.step("thaw", thaw, 1.);
        model.step("global", 0.6, 1.);
        model.step("shifted", local_jump, 1.);
        model.builtin(
            "held table",
            "sampled_signal",
            &[],
            json!({
                "interpolation":1,"t0":0,"v0":0,"t1":local_jump,"v1":1
            }),
        );
        model.equation("area", &["a", "b"], json!({"x":0}), "x' = a+b\ny = x");
        model.connect("shifted", "area", "a");
        model.connect("held table", "area", "b");
        for (solver, adaptive) in [
            (Solver::Euler, None),
            (Solver::Rk4, None),
            (Solver::Rk4, Some(options(1., 1e-6))),
        ] {
            let mut run =
                CompactRun::new_event_compact(model.compile(), solver, 1., adaptive).unwrap();
            run.step().unwrap();
            assert_eq!(run.time(), 0.1);
            for id in ["shifted", "held table"] {
                run.set_frozen(&[id.into()], true).unwrap();
            }
            run.step().unwrap();
            assert_eq!(run.time(), thaw);
            for id in ["shifted", "held table"] {
                run.set_frozen(&[id.into()], false).unwrap();
            }
            run.step().unwrap();
            assert_eq!(run.time(), 0.6);
            assert_eq!(
                [
                    read(&run, "global"),
                    read(&run, "shifted"),
                    read(&run, "held table"),
                    read(&run, "area")
                ],
                [1., 1., 1., 0.]
            );
        }
    }
}

#[test]
fn an_exact_known_time_does_not_round_past_the_transport_causal_boundary() {
    let jump = 0.375_f64.next_up();
    let delay = jump - 0.1;
    assert!(0.1 + delay < jump);
    let mut model = Model::new();
    model.step("first", 0.1, 1.);
    model.step("jump", jump, 1.);
    model.builtin(
        "lag",
        "transport_delay",
        &["u"],
        json!({"delay":delay,"initial":0}),
    );
    model.connect("jump", "lag", "u");
    let mut run = CompactRun::new_event_compact(model.compile(), RungeKutta4, delay, None).unwrap();
    run.step().unwrap();
    assert_eq!(run.time(), 0.1);
    run.step().unwrap();
    assert_eq!(run.time(), 0.1 + delay);
    assert_eq!(read(&run, "jump"), 0.);
    run.step().unwrap();
    assert_eq!(run.time(), jump);
    assert_eq!(read(&run, "jump"), 1.);
}
