# 0002 · Define the shared block diagram format

**Status** Done

**Dependencies** None.

## Description

Python, the server, and a graphical editor need to exchange the same model, including custom block and subsystem definitions.

## Goal

Save a diagram on one client and reconstruct its blocks, parameters, initial values, and connections on another.

## Proposed approach

Use a Rust library with a versioned JSON document containing a definition table and a root graph. Use a shared table scoped to the document and instance identifiers scoped to their graph. A definition declares its input and output port identifiers, parameter defaults, and continuous-state initial values. An instance refers to one definition and stores overrides by parameter or state identifier. An endpoint names an instance and a port. Keep connection order so a load error can identify the graph and the offending connection by index and endpoints.

Use explicit definition variants. A built-in definition carries its operation identifier. An equation definition carries its source as text so 0004 can choose how to parse it. A subsystem definition contains a graph that uses the same definition table. Each exposed input can bind to multiple internal inputs, and each exposed output binds to one internal output. Store the subsystem once and preserve its instances and their identifiers independently. Inline instance definitions would duplicate shared data, and flattening subsystems would discard the authoring structure needed by other clients.

Expose public model types and a JSON load operation that checks the format version and validates graph references, endpoint directions, and single-driver inputs in the root and subsystem graphs. Validate definition references, override names, and subsystem port bindings against their declared scopes. A subsystem input binding counts as a driver for its target. Allow unconnected inputs and output fan-out. Keep equation parsing, built-in evaluation, feedback compilation, and runtime state allocation in their respective later tickets.

## Acceptance criteria

- [x] Round-trip a diagram with two instances of one definition, a parameter override, a nonzero initial value, and an output connected to two inputs. The reconstructed diagram preserves each of them.
- [x] Round-trip a subsystem with exposed port bindings and an internal reference to an embedded equation definition. Loading from the JSON alone preserves the graph, bindings, and equation source.
- [x] Loading a connection with an unknown endpoint port, an input used as a source, an output used as a destination, or a second driver identifies the graph and offending connection. Test the same validation inside a subsystem and verify that an exposed input cannot also be driven by an internal connection.
- [x] Loading rejects an unsupported format version, an unknown definition reference, and an override for an undeclared parameter or state.
- [x] Build the library and run the model tests from a fresh copy of the proposed tracked tree with an empty Cargo target directory using the commands recorded in [AGENTS.md](../AGENTS.md#verification).
