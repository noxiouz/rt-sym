import { loadModel } from "./rt_sym_model.mjs";

export async function runMotor(bytes, solver = "euler") {
  const bundle = await loadModel(bytes);
  const motor = bundle.create(solver);
  try {
    const readings = [];
    for (let index = 0; index <= 3072; index++) {
      if (index === 0 || index === 384 || index === 1536 || index === 3072) {
        readings.push({
          index,
          time: motor.time,
          angle: motor.signal(["DC Motor"], "angle"),
          speed: motor.signal(["DC Motor"], "speed"),
          current: motor.signal(["DC Motor"], "current"),
        });
      }
      if (index < 3072) motor.step(1 / 1024);
    }
    return readings;
  } finally {
    motor.release();
  }
}
