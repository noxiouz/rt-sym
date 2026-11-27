import Dispatch
import Foundation
import Metal

let axisCount = 256
let steps = 1000
let step: Float = 0.001
let observed = [0, 128, 255]
let outputCount = (steps + 1) * observed.count * 3
let outputSize = outputCount * MemoryLayout<Float>.stride

func monotonicNow() -> UInt64 { DispatchTime.now().uptimeNanoseconds }
func elapsed(_ start: UInt64, _ end: UInt64 = monotonicNow()) -> Double {
    Double(end - start) * 0.000_000_001
}

struct BenchmarkError: Error {
    let message: String
}

struct Trial: Codable {
    let prepare: Double
    let executeAndSynchronize: Double
    let readback: Double
    let total: Double
    let gpuCommandTime: Double?
    let encodeAndSubmit: Double?
    let waitForCompletion: Double?
}

func cpuSIMD(_ input: Data) -> (Data, Trial) {
    typealias Lanes = SIMD8<Float>
    let started = monotonicNow()
    let width = Lanes.scalarCount
    let groups = axisCount / width
    let stride = MemoryLayout<Lanes>.stride
    let command = input.withUnsafeBytes { bytes in
        (0..<groups).map { bytes.loadUnaligned(fromByteOffset: $0 * stride, as: Lanes.self) }
    }
    func zeros(_ count: Int) -> UnsafeMutableBufferPointer<Lanes> {
        let buffer = UnsafeMutableBufferPointer<Lanes>.allocate(capacity: count)
        buffer.initialize(repeating: .zero)
        return buffer
    }
    // Two padding groups provide the shifted vector loads at the physical ends.
    // Set their nearest lane to the end mass position for a zero exterior force.
    var q = zeros(groups + 2)
    var nextQ = zeros(groups + 2)
    let v = zeros(groups)
    let z = zeros(groups)
    defer {
        for buffer in [q, nextQ, v, z] {
            buffer.deinitialize()
            buffer.deallocate()
        }
    }
    var trace = [Float](repeating: 0, count: outputCount)
    let prepared = monotonicNow()
    for sample in 1...steps {
        q[0][width - 1] = q[1][0]
        q[groups + 1][0] = q[groups][width - 1]
        let positions = UnsafeRawPointer(q.baseAddress!)
        let shift = MemoryLayout<Float>.stride
        for i in 0..<groups {
            let offset = (i + 1) * stride
            let current = q[i + 1]
            let left = positions.loadUnaligned(fromByteOffset: offset - shift, as: Lanes.self)
            let right = positions.loadUnaligned(fromByteOffset: offset + shift, as: Lanes.self)
            let elastic = (left - current) + (right - current)
            let error = command[i] - current
            let acceleration = 2 * error + z[i] - 3 * v[i] - current + 0.5 * elastic
            nextQ[i + 1] = current + step * v[i]
            v[i] += step * acceleration
            z[i] += step * error
        }
        swap(&q, &nextQ)
        for (series, axis) in observed.enumerated() {
            let column = sample * 9 + series * 3
            let group = axis / width
            let lane = axis % width
            trace[column] = q[group + 1][lane]
            trace[column + 1] = v[group][lane]
            trace[column + 2] = z[group][lane]
        }
    }
    let completed = monotonicNow()
    let result = trace.withUnsafeBytes { Data($0) }
    let ended = monotonicNow()
    return (result, Trial(prepare: elapsed(started, prepared), executeAndSynchronize: elapsed(prepared, completed),
                          readback: elapsed(completed, ended), total: elapsed(started, ended), gpuCommandTime: nil,
                          encodeAndSubmit: nil, waitForCompletion: nil))
}

func cpuScalar(_ input: Data) -> (Data, Trial) {
    let started = monotonicNow()
    let command = input.withUnsafeBytes { bytes in
        (0..<axisCount).map { bytes.loadUnaligned(fromByteOffset: $0 * MemoryLayout<Float>.stride, as: Float.self) }
    }
    var q = [Float](repeating: 0, count: axisCount)
    var v = q
    var z = q
    var nextQ = q
    var trace = [Float](repeating: 0, count: outputCount)
    let prepared = monotonicNow()
    let last = axisCount - 1
    for sample in 1...steps {
        let left = q[1] - q[0]
        let right = q[last - 1] - q[last]
        let leftError = command[0] - q[0]
        let rightError = command[last] - q[last]
        nextQ[0] = q[0] + step * v[0]
        v[0] += step * (2 * leftError + z[0] - 3 * v[0] - q[0] + 0.5 * left)
        z[0] += step * leftError
        nextQ[last] = q[last] + step * v[last]
        v[last] += step * (2 * rightError + z[last] - 3 * v[last] - q[last] + 0.5 * right)
        z[last] += step * rightError
        for i in 1..<last {
            let elastic = (q[i - 1] - q[i]) + (q[i + 1] - q[i])
            let error = command[i] - q[i]
            let acceleration = 2 * error + z[i] - 3 * v[i] - q[i] + 0.5 * elastic
            nextQ[i] = q[i] + step * v[i]
            v[i] += step * acceleration
            z[i] += step * error
        }
        swap(&q, &nextQ)
        for (series, i) in observed.enumerated() {
            let column = sample * 9 + series * 3
            trace[column] = q[i]
            trace[column + 1] = v[i]
            trace[column + 2] = z[i]
        }
    }
    let completed = monotonicNow()
    let result = trace.withUnsafeBytes { Data($0) }
    let ended = monotonicNow()
    return (result, Trial(prepare: elapsed(started, prepared), executeAndSynchronize: elapsed(prepared, completed),
                          readback: elapsed(completed, ended), total: elapsed(started, ended), gpuCommandTime: nil,
                          encodeAndSubmit: nil, waitForCompletion: nil))
}

struct GPU {
    let device: MTLDevice
    let queue: MTLCommandQueue
    let pipeline: MTLComputePipelineState
    let deviceAndQueue: Double
    let shaderJIT: Double
    let pipelineSetup: Double

    init(source: URL) throws {
        let started = monotonicNow()
        guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else {
            throw BenchmarkError(message: "Local Metal compute device unavailable")
        }
        self.device = device
        self.queue = queue
        let deviceReady = monotonicNow()
        let options = MTLCompileOptions()
        options.mathMode = .safe
        options.mathFloatingPointFunctions = .precise
        let library = try device.makeLibrary(source: String(contentsOf: source, encoding: .utf8), options: options)
        guard let function = library.makeFunction(name: "simulate_chain") else {
            throw BenchmarkError(message: "Metal shader has no simulate_chain kernel")
        }
        let libraryReady = monotonicNow()
        pipeline = try device.makeComputePipelineState(function: function)
        guard pipeline.maxTotalThreadsPerThreadgroup >= axisCount else {
            throw BenchmarkError(message: "Metal device cannot run the 256-lane threadgroup")
        }
        deviceAndQueue = elapsed(started, deviceReady)
        shaderJIT = elapsed(deviceReady, libraryReady)
        pipelineSetup = elapsed(libraryReady)
    }

    func run(_ input: Data) throws -> (Data, Trial) {
        let started = monotonicNow()
        let command = input.withUnsafeBytes { contents in
            device.makeBuffer(bytes: contents.baseAddress!, length: contents.count, options: [.storageModeShared])
        }
        guard let command,
              let trace = device.makeBuffer(length: outputSize, options: [.storageModeShared]) else {
            throw BenchmarkError(message: "Could not allocate shared Metal input and output buffers")
        }
        let prepared = monotonicNow()
        guard let commandBuffer = queue.makeCommandBuffer(),
              let encoder = commandBuffer.makeComputeCommandEncoder() else {
            throw BenchmarkError(message: "Could not create Metal dispatch")
        }
        encoder.setComputePipelineState(pipeline)
        encoder.setBuffer(command, offset: 0, index: 0)
        encoder.setBuffer(trace, offset: 0, index: 1)
        encoder.dispatchThreadgroups(MTLSize(width: 1, height: 1, depth: 1),
                                     threadsPerThreadgroup: MTLSize(width: axisCount, height: 1, depth: 1))
        encoder.endEncoding()
        commandBuffer.commit()
        let submitted = monotonicNow()
        commandBuffer.waitUntilCompleted()
        guard commandBuffer.status == .completed else {
            throw commandBuffer.error ?? BenchmarkError(message: "Metal command did not complete")
        }
        let completed = monotonicNow()
        // Shared memory still needs synchronization and a host-owned returned trace.
        let result = Data(bytes: trace.contents(), count: outputSize)
        let ended = monotonicNow()
        return (result, Trial(prepare: elapsed(started, prepared), executeAndSynchronize: elapsed(prepared, completed),
                              readback: elapsed(completed, ended), total: elapsed(started, ended),
                              gpuCommandTime: commandBuffer.gpuEndTime - commandBuffer.gpuStartTime,
                              encodeAndSubmit: elapsed(prepared, submitted),
                              waitForCompletion: elapsed(submitted, completed)))
    }
}

struct Results: Codable {
    let backend: String
    let device: String?
    let unifiedMemory: Bool?
    let deviceAndQueue: Double?
    let shaderJIT: Double?
    let pipelineSetup: Double?
    let inputRead: Double
    let coldThroughTrace: Double
    let inputBytes: Int
    let outputBytes: Int
    let trials: [Trial]
}

func benchmark() throws {
    let args = CommandLine.arguments
    guard args.count == 6, ["cpu-scalar", "cpu-simd", "metal"].contains(args[1]), let repeats = Int(args[5]), repeats >= 2 else {
        throw BenchmarkError(message: "usage: compact cpu-scalar|cpu-simd|metal COMMAND.f32 TRACE.f32 chain.metal REPEATS")
    }
    let started = monotonicNow()
    let input = try Data(contentsOf: URL(fileURLWithPath: args[2]))
    let inputRead = elapsed(started)
    guard input.count == axisCount * MemoryLayout<Float>.stride else {
        throw BenchmarkError(message: "Expected 256 float32 commands")
    }
    let gpu = args[1] == "metal" ? try GPU(source: URL(fileURLWithPath: args[4])) : nil
    var trials = [Trial]()
    var result = Data()
    var cold: Double = 0
    for i in 0..<repeats {
        let (trace, trial): (Data, Trial)
        if let gpu {
            (trace, trial) = try gpu.run(input)
        } else {
            (trace, trial) = args[1] == "cpu-simd" ? cpuSIMD(input) : cpuScalar(input)
        }
        if i == 0 {
            cold = elapsed(started)
            result = trace
        } else if trace != result {
            throw BenchmarkError(message: "A repeated trial returned a different trajectory")
        }
        trials.append(trial)
    }
    try result.write(to: URL(fileURLWithPath: args[3]))
    let results = Results(backend: args[1], device: gpu?.device.name, unifiedMemory: gpu?.device.hasUnifiedMemory,
                          deviceAndQueue: gpu?.deviceAndQueue, shaderJIT: gpu?.shaderJIT,
                          pipelineSetup: gpu?.pipelineSetup, inputRead: inputRead, coldThroughTrace: cold,
                          inputBytes: input.count, outputBytes: result.count, trials: trials)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    print(String(decoding: try encoder.encode(results), as: UTF8.self))
}

do {
    try benchmark()
} catch {
    FileHandle.standardError.write(Data("compact: \(error)\n".utf8))
    exit(1)
}
