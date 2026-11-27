#include <metal_stdlib>
using namespace metal;

// One group owns one installation. Neighbor positions must all come from
// the same accepted boundary. Velocities and integrals belong to each lane.
kernel void simulate_chain(
    device const float *command [[buffer(0)]],
    device float *trace [[buffer(1)]],
    uint axis [[thread_index_in_threadgroup]]
) {
    constexpr uint axisCount = 256;
    constexpr uint steps = 1000;
    constexpr float step = 0.001f;
    threadgroup float positions[axisCount];
    float q = 0.0f, v = 0.0f, z = 0.0f;
    float reference = command[axis];
    int observed = axis == 0 ? 0 : axis == 128 ? 1 : axis == 255 ? 2 : -1;
    positions[axis] = q;
    threadgroup_barrier(mem_flags::mem_threadgroup);
    for (uint index = 0; index <= steps; ++index) {
        if (observed >= 0) {
            uint column = index * 9 + uint(observed) * 3;
            trace[column] = q;
            trace[column + 1] = v;
            trace[column + 2] = z;
        }
        if (index == steps) break;
        float elastic = axis > 0 ? positions[axis - 1] - q : 0.0f;
        if (axis + 1 < axisCount) elastic += positions[axis + 1] - q;
        const float error = reference - q;
        const float acceleration = 2.0f * error + z - 3.0f * v - q + 0.5f * elastic;
        q += step * v;
        v += step * acceleration;
        z += step * error;
        threadgroup_barrier(mem_flags::mem_threadgroup);
        positions[axis] = q;
        threadgroup_barrier(mem_flags::mem_threadgroup);
    }
}
