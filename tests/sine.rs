use rt_sym::blocks::{BlockEvaluator, BuiltIn, Evaluation, Values};
use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::run::Run;
use rt_sym::solver::{advance, ForwardEuler, RungeKutta4, Stepper};
use rt_sym::{DefinitionKind, Document, Instance};
use std::f64::consts::{FRAC_PI_2, FRAC_PI_4};

const MODEL: &str = include_str!("fixtures/sine_integrator.json");

fn name(path: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path.iter().map(|part| (*part).into()).collect(),
        member: member.into(),
    }
}

fn sine(member: &str) -> QualifiedName {
    name(&["wave", "sine"], member)
}

fn named(document: &Document) -> BuiltIn {
    let DefinitionKind::Subsystem { graph, .. } = &document.definitions["wave"].kind else {
        unreachable!()
    };
    BuiltIn::resolve(document, &graph.instances["sine"]).unwrap()
}

fn configure(document: &mut Document, amplitude: f64, frequency: f64, phase: f64, offset: f64) {
    document.definitions.get_mut("sine").unwrap().parameters = Values::from([
        ("amplitude".into(), amplitude),
        ("frequency".into(), frequency),
        ("phase".into(), phase),
        ("offset".into(), offset),
    ]);
}

fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-12, "{actual} != {expected}");
}

#[test]
fn sine_declarations_and_effective_frequency_are_validated() {
    let document = Document::from_json(MODEL).unwrap();
    let instance = Instance {
        definition: "sine".into(),
        parameters: Values::new(),
        initial_state: Values::new(),
        disabled: None,
        parameter_refs: Default::default(),
    };
    for field in ["input", "output", "parameter", "continuous state"] {
        let mut invalid = document.clone();
        let definition = invalid.definitions.get_mut("sine").unwrap();
        match field {
            "input" => {
                definition.inputs.insert("u".into());
            }
            "output" => {
                definition.outputs.insert("q".into());
            }
            "parameter" => {
                definition.parameters.remove("phase");
            }
            _ => {
                definition.initial_state.insert("phase".into(), 0.0);
            }
        }
        let diagnostic = BuiltIn::resolve(&invalid, &instance)
            .unwrap_err()
            .to_string();
        assert!(diagnostic.contains(field), "{diagnostic}");
    }
    let mut invalid = document.clone();
    invalid
        .definitions
        .get_mut("sine")
        .unwrap()
        .parameters
        .insert("amplitude".into(), f64::INFINITY);
    assert!(BuiltIn::resolve(&invalid, &instance)
        .unwrap_err()
        .to_string()
        .contains("non-finite"));
    let mut effective = document;
    effective
        .definitions
        .get_mut("sine")
        .unwrap()
        .parameters
        .insert("frequency".into(), -1.0);
    assert!(CompiledDiagram::compile(&effective)
        .unwrap_err()
        .to_string()
        .contains("nonnegative finite frequency"));
    let DefinitionKind::Subsystem { graph, .. } =
        &mut effective.definitions.get_mut("wave").unwrap().kind
    else {
        unreachable!()
    };
    let override_ = &mut graph.instances.get_mut("sine").unwrap().parameters;
    override_.insert("frequency".into(), 1.0);
    assert!(CompiledDiagram::compile(&effective).is_ok());
    let DefinitionKind::Subsystem { graph, .. } =
        &mut effective.definitions.get_mut("wave").unwrap().kind
    else {
        unreachable!()
    };
    graph
        .instances
        .get_mut("sine")
        .unwrap()
        .parameters
        .insert("frequency".into(), f64::NAN);
    assert!(CompiledDiagram::compile(&effective)
        .unwrap_err()
        .to_string()
        .contains("non-finite"));
}

#[test]
fn sine_named_and_compiled_reads_are_order_independent_at_absolute_model_time() {
    let document = Document::from_json(MODEL).unwrap();
    let block = named(&document);
    let diagram = CompiledDiagram::compile(&document).unwrap();
    assert!(block.output_inputs("y").unwrap().is_empty());
    let empty = Values::new();
    let at = |time| Evaluation {
        time,
        inputs: &empty,
        state: &empty,
    };
    let check = |time, expected| {
        let named = block.output("y", &at(time)).unwrap();
        let compiled = diagram.evaluate(time, &[0.0]).unwrap();
        assert_eq!(compiled.signals[&sine("y")], named);
        assert_eq!(compiled.signals[&name(&["wave"], "y")], named);
        close(named, expected);
    };
    let readings = [
        (0.0, 2.0),
        (0.25, 5.0),
        (0.5, 2.0),
        (0.75, -1.0),
        (1.0, 2.0),
    ];
    for (time, expected) in readings.into_iter().chain(readings.into_iter().rev()) {
        check(time, expected);
    }
    check(-0.25, -1.0);
    check(2.0_f64.powi(52), 2.0);
}

#[test]
fn sine_supports_signed_zero_and_extreme_parameter_cases() {
    let huge = 2.0_f64.powi(1023);
    let large_phase = 2.0_f64.powi(54);
    let cases = [
        (-3.0, 1.0, 0.0, -2.0, 0.25, -5.0),
        (3.0, 0.0, FRAC_PI_2, -2.0, -7.0, 1.0),
        (-0.0, huge, large_phase, -4.0, 2.0, -4.0),
        (1.0, 1.0, large_phase, 0.0, 0.25, large_phase.cos()),
        (
            1.0,
            1.0,
            large_phase,
            0.0,
            2.0_f64.powi(52),
            large_phase.sin(),
        ),
    ];
    let mut document = Document::from_json(MODEL).unwrap();
    let empty = Values::new();
    for (amplitude, frequency, phase, offset, time, expected) in cases {
        configure(&mut document, amplitude, frequency, phase, offset);
        let block = named(&document);
        let values = Evaluation {
            time,
            inputs: &empty,
            state: &empty,
        };
        let actual = block.output("y", &values).unwrap();
        close(actual, expected);
        let diagram = CompiledDiagram::compile(&document).unwrap();
        assert_eq!(
            diagram.evaluate(time, &[0.0]).unwrap().signals[&sine("y")],
            actual
        );
    }
    configure(&mut document, 0.0, huge, 0.0, 1.0);
    assert!(named(&document)
        .output(
            "y",
            &Evaluation {
                time: f64::INFINITY,
                inputs: &empty,
                state: &empty
            }
        )
        .is_err());
    configure(&mut document, 1.0, huge, 0.0, 1.0);
    let diagnostic = CompiledDiagram::compile(&document)
        .unwrap()
        .evaluate(2.0, &[0.0])
        .unwrap_err()
        .to_string();
    assert!(
        diagnostic.contains(r#"output ["wave", "sine"]."y": non-finite sine cycle product"#),
        "{diagnostic}"
    );
}

fn check_sample_times<S: Stepper>(stepper: S, first_integral: f64, edited_integral: f64) {
    let document = Document::from_json(MODEL).unwrap();
    let mut run = Run::new(CompiledDiagram::compile(&document).unwrap(), stepper, 0.5).unwrap();
    assert_eq!(run.observation().signals[&sine("y")], 2.0);
    run.step().unwrap();
    assert_eq!(run.time(), 0.5);
    close(run.state()[0], first_integral);
    close(run.observation().signals[&sine("y")], 2.0);
    run.step().unwrap();
    assert_eq!(run.time(), 1.0);
    close(run.state()[0], 2.0);
    run.restart().unwrap();
    run.step().unwrap();
    run.pause();
    let recorded = run.trace()[1].snapshot.clone();
    run.edit_parameter(&sine("phase"), FRAC_PI_2).unwrap();
    close(run.observation().signals[&sine("y")], -1.0);
    close(run.state()[0], first_integral);
    assert_eq!(run.trace()[1].snapshot.signals, recorded.signals);
    let invalid = run
        .edit_parameter(&sine("frequency"), -1.0)
        .unwrap_err()
        .to_string();
    assert!(
        invalid.contains(r#"parameter ["wave", "sine"]."frequency""#)
            && invalid.contains("nonnegative")
    );
    close(run.observation().signals[&sine("y")], -1.0);
    run.resume();
    run.step().unwrap();
    assert_eq!(run.time(), 1.0);
    close(run.state()[0], edited_integral);
    assert_eq!(run.observation().signals[&sine("y")], 5.0);
    run.restart().unwrap();
    assert_eq!(run.time(), 0.0);
    assert_eq!(run.state()[0], 0.0);
    assert_eq!(run.observation().signals[&sine("y")], 5.0);
}

#[test]
fn sine_drives_the_integrator_at_solver_trial_times_and_edits_apply_to_live_time() {
    check_sample_times(ForwardEuler, 1.0, 0.5);
    check_sample_times(RungeKutta4, 2.0, 3.0);
}

#[test]
fn sine_frequency_edit_updates_only_the_qualified_instance_at_absolute_time() {
    let mut document = Document::from_json(MODEL).unwrap();
    document.root.instances.insert(
        "other".into(),
        Instance {
            definition: "wave".into(),
            parameters: Values::new(),
            initial_state: Values::new(),
            disabled: None,
            parameter_refs: Default::default(),
        },
    );
    let other_y = name(&["other", "sine"], "y");
    let mut run = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        ForwardEuler,
        0.5,
    )
    .unwrap();
    run.step().unwrap();
    run.pause();
    run.edit_parameter(&sine("frequency"), 0.5).unwrap();
    close(run.observation().signals[&sine("y")], 5.0);
    close(run.observation().signals[&other_y], 2.0);
    close(run.trace()[1].snapshot.signals[&sine("y")], 2.0);
    run.resume();
    run.step().unwrap();
    close(run.observation().signals[&sine("y")], 2.0);
    close(run.state()[0], 3.5);
}

#[test]
fn sine_nonfinite_trials_and_endpoints_preserve_the_boundary_and_allow_retry() {
    let mut document = Document::from_json(MODEL).unwrap();
    let h = 1.5 * 2.0_f64.powi(1023);
    configure(&mut document, h, 1.0, -FRAC_PI_2, h);
    for (solver, steppers) in [
        (&ForwardEuler as &dyn Stepper, &[0.5][..]),
        (&RungeKutta4 as &dyn Stepper, &[1.0, 0.5][..]),
    ] {
        for &step in steppers {
            let mut diagram = CompiledDiagram::compile(&document).unwrap();
            let initial = diagram.restart(0.0, &[0.0]).unwrap();
            let failure = advance(&mut diagram, solver, 0.0, &[0.0], step)
                .unwrap_err()
                .to_string();
            assert!(
                failure.contains(r#"output ["wave", "sine"]."y": non-finite block output"#),
                "{failure}"
            );
            assert_eq!(
                diagram.evaluate(0.0, &[0.0]).unwrap().signals,
                initial.signals
            );
            let retried = advance(&mut diagram, solver, 0.0, &[0.0], 0.125).unwrap();
            let mut fresh = CompiledDiagram::compile(&document).unwrap();
            fresh.restart(0.0, &[0.0]).unwrap();
            let fresh = advance(&mut fresh, solver, 0.0, &[0.0], 0.125).unwrap();
            assert_eq!(retried.time, 0.125);
            assert_eq!(retried.state, fresh.state);
            assert_eq!(retried.snapshot.signals, fresh.snapshot.signals);
        }
    }
    let mut euler = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        ForwardEuler,
        1.0,
    )
    .unwrap();
    assert_eq!(euler.step().unwrap().snapshot.signals[&sine("y")], 0.0);
    assert_eq!(euler.state(), &[0.0]);

    let mut run = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        RungeKutta4,
        0.5,
    )
    .unwrap();
    assert!(run.step().is_err());
    assert_eq!(run.time(), 0.0);
    assert_eq!(run.state(), &[0.0]);
    assert_eq!(run.trace().len(), 1);
    let mut run = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        RungeKutta4,
        0.125,
    )
    .unwrap();
    run.step().unwrap();
    run.pause();
    let before = run.observation().signals.clone();
    let state = run.state().to_vec();
    assert!(run
        .edit_parameter(&sine("phase"), FRAC_PI_4)
        .unwrap_err()
        .to_string()
        .contains("non-finite block output"));
    assert_eq!(run.observation().signals, before);
    assert_eq!(run.trace()[1].snapshot.signals, before);
    assert_eq!(run.state(), state);
    run.edit_parameter(&sine("frequency"), 2.0).unwrap();
    assert_eq!(run.observation().signals[&sine("y")], h);
}
