use rt_sym::blocks::BlockError;
use rt_sym::diagram::{CompiledDiagram, QualifiedName, Snapshot};
use rt_sym::run::{CompactRun, Run};
use rt_sym::solver::{AdaptiveOptions, ForwardEuler, RungeKutta4, Stepper};
use rt_sym::Document;
use serde_json::{json, Value};

struct Diagram(Value);

impl Diagram {
    fn new() -> Self {
        let catalog: Value =
            serde_json::from_str(include_str!("../python/rt_sym/block_library.json")).unwrap();
        let mut model =
            json!({"version":1,"definitions":{},"root":{"instances":{},"connections":[]}});
        for starter in catalog["starters"].as_array().unwrap() {
            if starter["section"] == "Hydraulics" || starter["id"] == "constant" {
                model["definitions"][starter["id"].as_str().unwrap()] =
                    starter["definition"].clone();
            }
        }
        Self(model)
    }

    fn place(&mut self, id: &str, starter: &str, parameters: Value, state: Value) {
        self.0["root"]["instances"][id] =
            json!({"definition":starter,"parameters":parameters,"initial_state":state});
    }

    fn constant(&mut self, id: &str, value: f64) {
        self.place(id, "constant", json!({"value":value}), json!({}));
    }

    fn wire(&mut self, source: (&str, &str), destination: (&str, &str)) {
        self.0["root"]["connections"].as_array_mut().unwrap().push(json!({
            "source":{"instance":source.0,"port":source.1},"destination":{"instance":destination.0,"port":destination.1}
        }));
    }

    fn compile(&self) -> Result<CompiledDiagram, BlockError> {
        CompiledDiagram::compile(&Document::from_json(&self.0.to_string()).unwrap())
    }
}

fn name(instance: &str, member: &str) -> QualifiedName {
    QualifiedName {
        instance: vec![instance.into()],
        member: member.into(),
    }
}

fn read(snapshot: &Snapshot, id: &str, member: &str) -> f64 {
    snapshot.signals[&name(id, member)]
}

fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() <= 1e-12, "{actual} vs {expected}");
}

#[test]
fn head_and_command_follow_the_forward_only_and_signed_curves() {
    let mut model = Diagram::new();
    model.constant("Head", 1.);
    model.constant("Command", 1.);
    model.constant("Opening", 0.25);
    model.place("Pump", "hydraulic_pump", json!({}), json!({}));
    model.place("Valve", "hydraulic_valve", json!({}), json!({}));
    model.place("Resistance", "hydraulic_resistance", json!({}), json!({}));
    model.wire(("Head", "y"), ("Pump", "head_rise"));
    model.wire(("Command", "y"), ("Pump", "command"));
    model.wire(("Opening", "y"), ("Valve", "opening"));
    model.wire(("Head", "y"), ("Valve", "head_drop"));
    model.wire(("Head", "y"), ("Resistance", "head_drop"));
    let mut run = Run::new(model.compile().unwrap(), ForwardEuler, 0.5).unwrap();
    run.pause();
    for (head, command, pump, valve, resistance) in [
        (1., 1., 2., 0.125, 0.5),
        (1., 0., 0., 0.125, 0.5),
        (4., 1., 0., 0.5, 2.),
        (-2., 0.5, 1.5, 0., -1.),
        (2., 1., 1., 0.25, 1.),
    ] {
        run.edit_parameter(&name("Head", "value"), head).unwrap();
        run.edit_parameter(&name("Command", "value"), command)
            .unwrap();
        let actual = ["Pump", "Valve", "Resistance"].map(|id| read(run.observation(), id, "q"));
        assert_eq!(actual, [pump, valve, resistance]);
    }
}

fn tank_loop(initial: f64) -> Diagram {
    let mut model = Diagram::new();
    model.constant("One", 1.);
    model.place(
        "Tank",
        "hydraulic_tank",
        json!({"area":2}),
        json!({"h":initial}),
    );
    model.place("Pump", "hydraulic_pump", json!({}), json!({}));
    model.place("Valve", "hydraulic_valve", json!({}), json!({}));
    for (source, target) in [
        (("One", "y"), ("Pump", "command")),
        (("One", "y"), ("Valve", "opening")),
        (("Tank", "h"), ("Pump", "head_rise")),
        (("Tank", "h"), ("Valve", "head_drop")),
        (("Pump", "q"), ("Tank", "qin")),
        (("Valve", "q"), ("Tank", "qout")),
    ] {
        model.wire(source, target);
    }
    model
}

fn step_and_check_fixed(solver: impl Stepper, expected: f64) {
    let mut transient = Run::new(tank_loop(1.).compile().unwrap(), solver, 0.5).unwrap();
    transient.step().unwrap();
    close(read(transient.observation(), "Tank", "h"), expected);
    let state = transient.state().to_vec();
    let accepted = transient.trace().len();
    transient.pause();
    let error = transient
        .edit_parameter(&name("Tank", "area"), 0.)
        .unwrap_err();
    let text = error.to_string();
    assert!(
        text.contains("Tank") && text.contains("division by zero"),
        "{text}"
    );
    assert_eq!(transient.state(), state);
    assert_eq!(transient.trace().len(), accepted);
    assert_eq!(transient.time(), 0.5);
    assert_eq!(read(transient.observation(), "Tank", "h"), state[0]);
}

#[test]
fn storage_breaks_feedback_and_matches_fixed_and_adaptive_solver_stages() {
    step_and_check_fixed(ForwardEuler, 11. / 8.);
    step_and_check_fixed(RungeKutta4, 43013. / 32768.);
    let options = AdaptiveOptions {
        min_step: 0.5,
        max_step: 0.5,
        abs_tol: 1e-5,
        rel_tol: 0.,
    };
    let mut adaptive = CompactRun::new_adaptive_compact(
        tank_loop(1.).compile().unwrap(),
        RungeKutta4,
        0.5,
        options,
    )
    .unwrap();
    adaptive.step().unwrap();
    let slot = adaptive.names().signals[&name("Tank", "h")];
    close(adaptive.observation()[slot], 68823797. / 52428800.);

    let mut equilibrium = Run::new(tank_loop(2.).compile().unwrap(), RungeKutta4, 0.5).unwrap();
    for _ in 0..4 {
        equilibrium.step().unwrap();
        assert_eq!(read(equilibrium.observation(), "Tank", "h"), 2.);
        assert_eq!(read(equilibrium.observation(), "Pump", "q"), 1.);
        assert_eq!(read(equilibrium.observation(), "Valve", "q"), 1.);
    }
}

#[test]
fn separate_tank_placements_keep_independent_levels_and_report_invalid_arithmetic() {
    let mut model = Diagram::new();
    model.constant("Fill", 3.);
    model.constant("Drain", 1.);
    model.place("A", "hydraulic_tank", json!({"area":2}), json!({"h":1}));
    model.place("B", "hydraulic_tank", json!({"area":4}), json!({"h":2}));
    for tank in ["A", "B"] {
        model.wire(("Fill", "y"), (tank, "qin"));
        model.wire(("Drain", "y"), (tank, "qout"));
    }
    let mut run = Run::new(model.compile().unwrap(), ForwardEuler, 0.5).unwrap();
    run.step().unwrap();
    assert_eq!(read(run.observation(), "A", "h"), 1.5);
    assert_eq!(read(run.observation(), "B", "h"), 2.25);
    model.0["root"]["instances"]["B"]["parameters"]["area"] = json!(0);
    let error = Run::new(model.compile().unwrap(), ForwardEuler, 0.5)
        .err()
        .unwrap()
        .to_string();
    assert!(
        error.contains("B") && error.contains("division by zero"),
        "{error}"
    );

    let mut direct = Diagram::new();
    for block in ["Left", "Right"] {
        direct.place(block, "hydraulic_resistance", json!({}), json!({}));
    }
    direct.wire(("Left", "q"), ("Right", "head_drop"));
    direct.wire(("Right", "q"), ("Left", "head_drop"));
    let error = direct.compile().unwrap_err().to_string();
    assert!(
        error.contains("instantaneous output cycle")
            && error.contains("Left")
            && error.contains("Right"),
        "{error}"
    );
}
