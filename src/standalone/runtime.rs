// This standard-library runtime is combined with generated, model-specific
// statements and name tables before rustc builds the exported library.

use std::mem;
use std::slice;
use delay::{histories, DelayHistory, Sample, SamplePhase};
use discrete::{Memory, Rule};

const OK: i32 = 0;
const INVALID_ARGUMENT: i32 = 1;
const NOT_FOUND: i32 = 2;
const NUMERICAL_ERROR: i32 = 3;

const SOLVER_EULER: u32 = 0;
const SOLVER_RK4: u32 = 1;

struct Name {
    path: &'static [&'static str],
    member: &'static str,
    slot: usize,
}

#[repr(C)]
pub struct Bytes {
    data: *const u8,
    length: usize,
}

impl Bytes {
    fn view(name: &'static str) -> Self {
        Self {
            data: name.as_ptr(),
            length: name.len(),
        }
    }

    unsafe fn read(&self) -> Option<&[u8]> {
        if self.length == 0 {
            Some(&[])
        } else if self.data.is_null() || self.length > isize::MAX as usize {
            None
        } else {
            Some(slice::from_raw_parts(self.data, self.length))
        }
    }
}

struct Endpoint {
    signals: Vec<f64>,
    rates: Vec<f64>,
    history: Vec<Option<Sample>>,
    controls: Vec<Option<Memory>>,
}

struct DelayCapture {
    input: usize,
    output: usize,
    delay: usize,
}

struct UnitCapture {
    history: usize,
    input: usize,
    output: usize,
}

struct ControlCapture {
    inputs: [usize; 2],
    rule: Rule,
}

pub struct Model {
    solver: u32,
    time: f64,
    state: Vec<f64>,
    endpoint: Endpoint,
    delays: Vec<DelayHistory>,
}

fn finite(value: f64) -> Result<f64, i32> {
    if value.is_finite() {
        Ok(value)
    } else {
        Err(NUMERICAL_ERROR)
    }
}

#[allow(dead_code)]
fn sample_at(time: f64, input: f64, previous: Option<Sample>) -> Result<Sample, i32> {
    let output = if let Some(previous) = previous {
        if time == previous.time {
            return Ok(previous);
        }
        let interval = finite(time - previous.time)?;
        if interval <= 0.0 {
            return Err(NUMERICAL_ERROR);
        }
        finite((input - previous.input) / interval)?
    } else {
        0.0
    };
    Ok(Sample {
        time,
        input,
        output,
    })
}

fn evaluate(
    time: f64,
    state: &[f64],
    history: &[Option<Sample>],
    controls: &[Option<Memory>],
    delays: &[DelayHistory],
    phase: SamplePhase,
) -> Result<Endpoint, i32> {
    let mut endpoint = Endpoint {
        signals: vec![0.0; SIGNAL_COUNT],
        rates: vec![0.0; INITIAL_STATE.len()],
        history: vec![None; HISTORY_COUNT],
        controls: Vec::new(),
    };
    let staged = if phase == SamplePhase::Endpoint && !CONTROL_CAPTURES.is_empty() {
        evaluate_preview(time, state, history, controls, delays, phase, &mut endpoint)?;
        CONTROL_CAPTURES.iter().enumerate().map(|(index, capture)| {
            let previous = controls.get(index).copied().flatten();
            let inputs = capture.inputs.map(|slot| endpoint.signals[slot]);
            capture.rule.transition(previous, time, inputs).map(Some).map_err(|_| NUMERICAL_ERROR)
        }).collect::<Result<Vec<_>, _>>()?
    } else {
        Vec::new()
    };
    let visible_controls = if staged.is_empty() { controls } else { &staged };
    evaluate_model(time, state, history, visible_controls, delays, phase, &mut endpoint)?;
    endpoint.controls = staged;
    if phase == SamplePhase::Endpoint {
        for capture in UNIT_CAPTURES {
            endpoint.history[capture.history] = Some(Sample::capture(
                history[capture.history], time, endpoint.signals[capture.input],
                endpoint.signals[capture.output],
            ));
        }
    }
    Ok(endpoint)
}

fn accept_delays(delays: &mut [DelayHistory], time: f64, signals: &[f64]) -> Result<(), i32> {
    for (capture, history) in DELAY_CAPTURES.iter().zip(delays.iter_mut()) {
        history.reserve(time, signals[capture.input]).map_err(|_| NUMERICAL_ERROR)?;
    }
    for (capture, history) in DELAY_CAPTURES.iter().zip(delays) {
        history.accept(time, signals[capture.input], signals[capture.output], PARAMETERS[capture.delay]);
    }
    Ok(())
}

fn names(kind: u32) -> Option<&'static [Name]> {
    match kind {
        0 => Some(SIGNAL_NAMES),
        1 => Some(STATE_NAMES),
        _ => None,
    }
}

#[no_mangle]
pub extern "C" fn rt_sym_abi_version() -> u32 {
    1
}

#[no_mangle]
pub unsafe extern "C" fn rt_sym_create(out: *mut *mut Model) -> i32 {
    rt_sym_create_with_solver(SOLVER_EULER, out)
}

#[no_mangle]
pub unsafe extern "C" fn rt_sym_create_with_solver(solver: u32, out: *mut *mut Model) -> i32 {
    if out.is_null() || !matches!(solver, SOLVER_EULER | SOLVER_RK4) {
        return INVALID_ARGUMENT;
    }
    let time = 0.0;
    let state = INITIAL_STATE.to_vec();
    let endpoint = match evaluate(time, &state, &vec![None; HISTORY_COUNT], &[], &[], SamplePhase::Endpoint) {
        Ok(endpoint) => endpoint,
        Err(status) => return status,
    };
    let mut delays = match histories(DELAY_CAPTURES.len()) {
        Ok(delays) => delays,
        Err(_) => return NUMERICAL_ERROR,
    };
    if let Err(status) = accept_delays(&mut delays, time, &endpoint.signals) {
        return status;
    }
    out.write(Box::into_raw(Box::new(Model {
        solver,
        time,
        state,
        endpoint,
        delays,
    })));
    OK
}

#[no_mangle]
pub unsafe extern "C" fn rt_sym_destroy(model: *mut Model) {
    if !model.is_null() {
        drop(Box::from_raw(model));
    }
}

#[no_mangle]
pub unsafe extern "C" fn rt_sym_step(model: *mut Model, step: f64) -> i32 {
    let Some(model) = model.as_mut() else {
        return INVALID_ARGUMENT;
    };
    if !step.is_finite() || step <= 0.0 || step > MINIMUM_DELAY {
        return INVALID_ARGUMENT;
    }
    let time = model.time + step;
    let elapsed = time - model.time;
    if !time.is_finite() || !elapsed.is_finite() || elapsed <= 0.0 {
        return NUMERICAL_ERROR;
    }
    let state = match model.solver {
        SOLVER_EULER => model
            .state
            .iter()
            .zip(&model.endpoint.rates)
            .map(|(state, rate)| finite(state + elapsed * rate))
            .collect(),
        SOLVER_RK4 => rk4::candidate(
            model.time, time, elapsed, &model.state,
            |trial_time, trial_state| {
                evaluate(trial_time, trial_state, &model.endpoint.history, &model.endpoint.controls, &model.delays, SamplePhase::Trial)
                    .map(|trial| trial.rates)
            },
            |_| NUMERICAL_ERROR,
        ),
        _ => unreachable!("native solver was validated at creation"),
    };
    let mut state = match state {
        Ok(state) => state,
        Err(status) => return status,
    };
    for &slot in DORMANT_STATES {
        state[slot] = model.state[slot];
    }
    let endpoint = match evaluate(time, &state, &model.endpoint.history, &model.endpoint.controls, &model.delays, SamplePhase::Endpoint) {
        Ok(endpoint) => endpoint,
        Err(status) => return status,
    };
    if let Err(status) = accept_delays(&mut model.delays, time, &endpoint.signals) {
        return status;
    }
    model.time = time;
    model.state = state;
    model.endpoint = endpoint;
    OK
}

#[no_mangle]
pub unsafe extern "C" fn rt_sym_time(model: *const Model, out: *mut f64) -> i32 {
    let Some(model) = model.as_ref() else {
        return INVALID_ARGUMENT;
    };
    if out.is_null() {
        return INVALID_ARGUMENT;
    }
    out.write(model.time);
    OK
}

#[no_mangle]
pub extern "C" fn rt_sym_name_count(kind: u32) -> usize {
    names(kind).map_or(0, |names| names.len())
}

#[no_mangle]
pub unsafe extern "C" fn rt_sym_name(
    kind: u32,
    index: usize,
    depth: *mut usize,
    member: *mut Bytes,
) -> i32 {
    let Some(names) = names(kind) else {
        return INVALID_ARGUMENT;
    };
    if depth.is_null() || member.is_null() {
        return INVALID_ARGUMENT;
    }
    let Some(name) = names.get(index) else {
        return NOT_FOUND;
    };
    depth.write(name.path.len());
    member.write(Bytes::view(name.member));
    OK
}

#[no_mangle]
pub unsafe extern "C" fn rt_sym_name_segment(
    kind: u32,
    index: usize,
    segment: usize,
    out: *mut Bytes,
) -> i32 {
    let Some(names) = names(kind) else {
        return INVALID_ARGUMENT;
    };
    if out.is_null() {
        return INVALID_ARGUMENT;
    }
    let Some(name) = names.get(index).and_then(|name| name.path.get(segment)) else {
        return NOT_FOUND;
    };
    out.write(Bytes::view(name));
    OK
}

#[no_mangle]
pub unsafe extern "C" fn rt_sym_lookup(
    kind: u32,
    path: *const Bytes,
    depth: usize,
    member: Bytes,
    out: *mut usize,
) -> i32 {
    let Some(names) = names(kind) else {
        return INVALID_ARGUMENT;
    };
    if out.is_null()
        || (depth != 0 && path.is_null())
        || depth > isize::MAX as usize / mem::size_of::<Bytes>()
    {
        return INVALID_ARGUMENT;
    }
    let path = if depth == 0 {
        &[]
    } else {
        slice::from_raw_parts(path, depth)
    };
    let Some(member) = member.read() else {
        return INVALID_ARGUMENT;
    };
    let Some(parts) = path
        .iter()
        .map(|part| part.read())
        .collect::<Option<Vec<_>>>()
    else {
        return INVALID_ARGUMENT;
    };
    let found = names.iter().position(|name| {
        name.member.as_bytes() == member
            && name
                .path
                .iter()
                .map(|part| part.as_bytes())
                .eq(parts.iter().copied())
    });
    let Some(index) = found else { return NOT_FOUND };
    out.write(index);
    OK
}

#[no_mangle]
pub unsafe extern "C" fn rt_sym_value(
    model: *const Model,
    kind: u32,
    index: usize,
    out: *mut f64,
) -> i32 {
    let Some(model) = model.as_ref() else {
        return INVALID_ARGUMENT;
    };
    let Some(names) = names(kind) else {
        return INVALID_ARGUMENT;
    };
    if out.is_null() {
        return INVALID_ARGUMENT;
    }
    let Some(name) = names.get(index) else {
        return NOT_FOUND;
    };
    let values = if kind == 0 {
        &model.endpoint.signals
    } else {
        &model.state
    };
    out.write(values[name.slot]);
    OK
}
