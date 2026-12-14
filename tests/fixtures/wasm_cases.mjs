const unequalSteps = [[1, 0.25], [1, 0.125], [1, 0.5]];

export const cases = {
  motor: [[384, 1/1024], [1152, 1/1024], [1536, 1/1024]],
  vector: [[1, 0.25], [1, 0.125], [1, 0.5]],
  unicode: [[1, 0.25], [1, 0.125], [1, 0.5]],
  guard: [[1, 1], [1, 2], [1, 0.25], [1, 0.125], [1, 0.5]],
  transport: [[1, 1.125], [1, 1], [1, 0.5], [1, 0.5], [1, 0.5], [1, 0.5]],
  startup: [],
  disabled: unequalSteps,
  disabled_zero: unequalSteps,
  disabled_enabled: unequalSteps,
  project_variables: unequalSteps,
  subsystem_parameters: unequalSteps,
  equation_functions: [[1, 0.5]],
  equation_function_rollback: [[1, 1], [1, 0.25]],
  logic_switch: [[1, .25], [1, .25], [1, .25]],
  logic_switch_rollback: [[1, .25], [1, .125]],
  sampled_controls: Array.from({ length: 5 }, () => [1, .25]),
  sampled_controls_mixed: [[1, 1], [1, 1]],
  sampled_controls_rollback: [[1, .25], [1, .125]],
};

function status(error) {
  const code = { invalid_argument: 1, not_found: 2, numerical_error: 3 }[error.code];
  if (code === undefined) throw error;
  return code;
}

export function trace(bundle, solver, schedule) {
  let model;
  try {
    model = bundle.create(solver);
  } catch (error) {
    return [{ status: status(error) }];
  }
  try {
    function report(status) {
      const row = { status, time: model.time };
      for (const kind of ["signal", "state"]) {
        row[kind] = bundle.names(kind).map(({ path, member }) => [path, member, model[kind](path, member)]);
      }
      return row;
    }
    const readings = [report(0)];
    for (const [count, interval] of schedule) {
      let code = 0;
      for (let step = 0; step < count; step++) {
        try {
          model.step(interval);
        } catch (error) {
          code = status(error);
          break;
        }
      }
      readings.push(report(code));
    }
    return readings;
  } finally {
    model.release();
  }
}
