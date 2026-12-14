use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::run::CompactRun;
use rt_sym::solver::{AdaptiveOptions, ForwardEuler};
use rt_sym::Document;
use serde_json::{json, Value};

fn instance(definition: &str) -> Value {
    json!({"definition":definition,"parameters":{},"initial_state":{}})
}

fn wire(source: (&str, &str), target: (&str, &str)) -> Value {
    json!({"source":{"instance":source.0,"port":source.1},"destination":{"instance":target.0,"port":target.1}})
}

fn model(equation: &str, initial: f64) -> Value {
    json!({"version":1,"definitions":{"plant":{"kind":"equation","source":equation,
          "inputs":[],"outputs":["y"],"parameters":{},"initial_state":{"x":initial}}},
          "root":{"instances":{"plant":instance("plant")},"connections":[]}})
}

fn builtin(model: &mut Value, id: &str, operation: &str, inputs: &[&str], parameters: Value) {
    model["definitions"][id] = json!({"kind":"built_in","operation":operation,"inputs":inputs,
         "outputs":["y"],"parameters":parameters,"initial_state":{}});
    model["root"]["instances"][id] = instance(id);
}

fn connect(model: &mut Value, source: (&str, &str), target: (&str, &str)) {
    model["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .push(wire(source, target));
}

fn options(min_step: f64, max_step: f64, abs_tol: f64, rel_tol: f64) -> AdaptiveOptions {
    AdaptiveOptions {
        min_step,
        max_step,
        abs_tol,
        rel_tol,
    }
}

fn run(model: &Value, initial_step: f64, options: AdaptiveOptions) -> CompactRun<ForwardEuler> {
    let document = Document::from_json(&model.to_string()).unwrap();
    CompactRun::new_adaptive_compact(
        CompiledDiagram::compile(&document).unwrap(),
        ForwardEuler,
        initial_step,
        options,
    )
    .unwrap()
}

fn signal(run: &CompactRun<ForwardEuler>, id: &str) -> f64 {
    let slot = run.names().signals[&QualifiedName {
        instance: vec![id.into()],
        member: "y".into(),
    }];
    run.observation()[slot]
}

fn near(value: f64, expected: f64) {
    assert!((value - expected).abs() < 1e-13, "{value} vs {expected}");
}

#[test]
fn adaptive_decay_tracks_analytic_values_and_repeats_after_restart() {
    let model = model("x' = -x\ny = x", 1.0);
    let mut errors = Vec::new();
    for (abs_tol, rel_tol) in [(1e-6, 1e-3), (1e-9, 1e-6)] {
        let mut run = run(&model, 0.5, options(1e-6, 1.0, abs_tol, rel_tol));
        let collect = |run: &mut CompactRun<ForwardEuler>| {
            let mut results = Vec::new();
            while run.time() < 4.0 {
                run.step().unwrap();
                results.push((
                    run.time(),
                    run.state()[0],
                    run.adaptive_status().unwrap().last_step.unwrap(),
                ));
            }
            results
        };
        let times = collect(&mut run);
        assert!(times.windows(2).any(|rows| rows[0].2 != rows[1].2));
        errors.push(
            times
                .iter()
                .filter(|row| row.0 <= 4.0)
                .map(|&(t, x, _)| (x - (-t).exp()).abs())
                .fold(0.0, f64::max),
        );
        run.restart().unwrap();
        assert_eq!(run.adaptive_status().unwrap().last_step, None);
        assert_eq!(run.adaptive_status().unwrap().rejected_steps, 0);
        assert_eq!(collect(&mut run), times);
    }
    assert!(errors[1] < 1e-6 && errors[1] < errors[0], "{errors:?}");
}

#[test]
fn rejected_steps_keep_sampled_states_and_honor_retry_bounds() {
    let mut model = model("x' = -x\ny = x", 1.0);
    builtin(
        &mut model,
        "memory",
        "unit_delay",
        &["u"],
        json!({"initial":-1}),
    );
    builtin(&mut model, "rate", "differentiator", &["u"], json!({}));
    connect(&mut model, ("plant", "y"), ("memory", "u"));
    connect(&mut model, ("plant", "y"), ("rate", "u"));
    let mut failed = run(&model, 1.0, options(1.0, 1.0, 1e-6, 0.0));
    let before = failed.observation().clone();
    assert!(failed
        .step()
        .unwrap_err()
        .to_string()
        .contains("embedded error ratio"));
    assert_eq!(failed.trace().len(), 1);
    assert_eq!(failed.time(), 0.0);
    assert_eq!(failed.state(), &[1.0]);
    assert_eq!(failed.observation(), &before);
    assert_eq!(failed.adaptive_status().unwrap().rejected_steps, 1);
    assert_eq!(failed.adaptive_status().unwrap().last_step, None);

    let mut recovered = run(&model, 1.0, options(0.25, 1.0, 1e-6, 0.0));
    recovered.step().unwrap();
    assert_eq!(recovered.time(), 0.25);
    assert_eq!(recovered.adaptive_status().unwrap().rejected_steps, 1);
    near(signal(&recovered, "plant"), 1913981.0 / 2457600.0);
    near(signal(&recovered, "rate"), -543619.0 / 614400.0);
    assert_eq!(signal(&recovered, "memory"), 1.0);

    let mut exhausted = run(&model, 1e250, options(1e-30, 1e250, 1e-8, 0.0));
    assert!(exhausted
        .step()
        .unwrap_err()
        .to_string()
        .contains("16 attempts"));
    assert_eq!(exhausted.adaptive_status().unwrap().rejected_steps, 16);
    assert_eq!(exhausted.trace().len(), 1);
    assert_eq!(exhausted.observation(), &before);
}

#[test]
fn unit_delay_is_held_through_both_endpoint_trials() {
    let mut model = model("x' = s + u\ny = x", 0.0);
    model["definitions"]["plant"]["inputs"] = json!(["s", "u"]);
    builtin(
        &mut model,
        "step",
        "step",
        &[],
        json!({"before":0,"after":1,"time":1}),
    );
    builtin(
        &mut model,
        "memory",
        "unit_delay",
        &["u"],
        json!({"initial":-1}),
    );
    connect(&mut model, ("step", "y"), ("memory", "u"));
    connect(&mut model, ("step", "y"), ("plant", "s"));
    connect(&mut model, ("memory", "y"), ("plant", "u"));
    let mut run = run(&model, 1.0, options(1.0, 1.0, 0.02, 0.0));
    for (index, expect) in [-73.0 / 84.0, 11.0 / 84.0].into_iter().enumerate() {
        run.step().unwrap();
        assert_eq!(signal(&run, "memory"), index as f64);
        near(signal(&run, "plant"), expect);
    }
}

#[test]
fn failed_later_trials_and_failed_endpoint_evaluations_can_retry() {
    for endpoint_only in [false, true] {
        let mut model = model("x' = -x\ny = x", 1.0);
        builtin(
            &mut model,
            "step",
            "step",
            &[],
            json!({"before":0,"after":1,"time":0.75}),
        );
        builtin(&mut model, "one", "constant", &[], json!({"value":1}));
        builtin(
            &mut model,
            "memory",
            "unit_delay",
            &["u"],
            json!({"initial":-1}),
        );
        connect(&mut model, ("one", "y"), ("memory", "u"));
        model["definitions"]["guard"] = json!({"kind":"equation","source":if endpoint_only {"y = 1 / (u - s)"} else {"y = 1 / (1 - s)"},
            "parameters":{},"initial_state":{},"inputs":["u","s"],"outputs":["y"]});
        model["root"]["instances"]["guard"] = instance("guard");
        connect(&mut model, ("step", "y"), ("guard", "s"));
        connect(&mut model, ("memory", "y"), ("guard", "u"));
        let mut failed = run(&model, 1.0, options(1.0, 1.0, 0.1, 0.0));
        let error = failed.step().unwrap_err().to_string();
        assert_eq!(
            error.contains("Dormand–Prince stage"),
            !endpoint_only,
            "{error}"
        );
        assert!(error.contains("division by zero"), "{error}");
        assert_eq!(failed.trace().len(), 1);
        assert_eq!(signal(&failed, "memory"), -1.0);
        let mut retried = run(&model, 1.0, options(0.5, 1.0, 0.1, 0.0));
        let mut clean = run(&model, 0.5, options(0.5, 1.0, 0.1, 0.0));
        retried.step().unwrap();
        clean.step().unwrap();
        assert_eq!(retried.time(), 0.5);
        assert_eq!(retried.observation(), clean.observation());
        assert_eq!(retried.adaptive_status().unwrap().rejected_steps, 1);
    }
}

#[test]
fn adaptive_lag_cap_and_clock_floor_use_only_active_delays() {
    let mut model = model("x' = 2\ny = x", 0.0);
    builtin(
        &mut model,
        "delay",
        "transport_delay",
        &["u"],
        json!({"delay":0.75,"initial":-5}),
    );
    builtin(&mut model, "rate", "differentiator", &["u"], json!({}));
    connect(&mut model, ("plant", "y"), ("delay", "u"));
    connect(&mut model, ("plant", "y"), ("rate", "u"));
    let mut lag = run(&model, 0.5, options(0.125, 1.0, 1e-6, 1e-3));
    for (time, delayed) in [(0.5, -5.0), (1.25, 1.0), (2.0, 2.5)] {
        lag.step().unwrap();
        assert_eq!(lag.time(), time);
        near(signal(&lag, "delay"), delayed);
        near(signal(&lag, "rate"), 2.0);
    }
    let delay = vec!["delay".into()];
    lag.set_frozen(&delay, true).unwrap();
    lag.step().unwrap();
    assert_eq!(lag.time(), 3.0);
    near(signal(&lag, "delay"), 2.5);
    lag.set_frozen(&delay, false).unwrap();
    lag.step().unwrap();
    assert_eq!(lag.time(), 3.75);
    near(signal(&lag, "delay"), 4.0);

    let document = Document::from_json(&model.to_string()).unwrap();
    let rejected = CompactRun::new_adaptive_compact(
        CompiledDiagram::compile(&document).unwrap(),
        ForwardEuler,
        0.9,
        options(0.8, 1.0, 1e-6, 1e-3),
    );
    assert!(rejected
        .err()
        .unwrap()
        .to_string()
        .contains("adaptive minimum"));
    model["version"] = 2.into();
    model["required_features"] = json!(["block_disable"]);
    model["root"]["instances"]["delay"]["disabled"] = "zero".into();
    let mut disabled = run(&model, 0.9, options(0.8, 1.0, 1e-6, 1e-3));
    disabled.step().unwrap();
    assert_eq!(disabled.time(), 0.9);
    assert_eq!(signal(&disabled, "delay"), 0.0);
}

#[test]
fn adaptive_retries_use_distinct_shifted_endpoints_and_recover_clock_overflow() {
    let mut fixture = model("x' = -x\ny = x", 1.0);
    builtin(&mut fixture, "source", "constant", &[], json!({"value":2}));
    builtin(
        &mut fixture,
        "delay",
        "transport_delay",
        &["u"],
        json!({"delay":1.5, "initial":-1}),
    );
    connect(&mut fixture, ("source", "y"), ("delay", "u"));
    let large = 2.0_f64.powi(53);
    let width = options(0.25, large, 0.002, 0.0);
    for delay in [1.5, 1.0] {
        fixture["definitions"]["delay"]["parameters"]["delay"] = json!(delay);
        let mut shifted = run(&fixture, large, width);
        let paths = [vec!["plant".into()], vec!["delay".into()]];
        for path in &paths {
            shifted.set_frozen(path, true).unwrap();
        }
        shifted.step().unwrap();
        assert_eq!(shifted.time(), large);
        assert_eq!(shifted.state(), &[1.0]);
        for path in &paths {
            shifted.set_frozen(path, false).unwrap();
        }
        if delay == 1.0 {
            assert!(shifted
                .step()
                .unwrap_err()
                .to_string()
                .contains("cannot advance all active clocks"));
            assert_eq!(shifted.time(), large);
            assert_eq!(shifted.trace().len(), 2);
        } else {
            shifted.step().unwrap();
            assert_eq!(shifted.time(), large + 2.0);
            assert_eq!(shifted.adaptive_status().unwrap().last_step, Some(2.0));
            assert_eq!(shifted.adaptive_status().unwrap().rejected_steps, 1);
            near(shifted.state()[0], 221.0 / 600.0);
        }
    }

    let mut fixture =
        json!({"version":1,"definitions":{},"root":{"instances":{},"connections":[]}});
    builtin(&mut fixture, "source", "constant", &[], json!({"value":2}));
    let mut source = run(&fixture, 1e308, options(1e307, 1e308, 1e-9, 0.0));
    source.step().unwrap();
    source.step().unwrap();
    assert_eq!(source.time(), 1.5e308);
    assert_eq!(source.adaptive_status().unwrap().rejected_steps, 1);
}

#[test]
fn adaptive_stage_arithmetic_rescales_extreme_rates() {
    for (rate, width, expected) in [
        (f64::from_bits(2), 2.0_f64.powi(1023), 2.0_f64.powi(-50)),
        (2.0_f64.powi(1023), 2.0_f64.powi(-10), 2.0_f64.powi(1013)),
    ] {
        let mut fixture = model("x' = r\ny = x", 0.0);
        fixture["definitions"]["plant"]["parameters"]["r"] = json!(rate);
        let mut experiment = run(&fixture, width, options(width, width, 1e-20, 0.0));
        experiment.step().unwrap();
        near(experiment.state()[0] / expected, 1.0);
    }
    let fixture = model("x' = -x\ny = x", 1e308);
    let mut experiment = run(&fixture, 0.25, options(0.25, 0.25, f64::MAX, f64::MAX));
    experiment.step().unwrap();
    near(experiment.state()[0] / 1e308, 1913981.0 / 2457600.0);
}
