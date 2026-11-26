# 0002 · Define the shared block diagram format

**Status** Open

**Dependencies** None.

## Description

Python, the server, and a graphical editor need to exchange the same model, including custom block and subsystem definitions.

## Goal

Save a diagram on one client and reconstruct its blocks, parameters, initial values, and connections on another.

## Proposed approach

Start with a small model library and its round-trip tests. Rust is the proposed implementation language. Represent definitions separately from their instances, give ports and instances stable identifiers, and store each connection as an output and an input. A versioned JSON document can hold the graph and every referenced custom block and subsystem definition. A client opening a file on a laptop sends this document to the server, which can reconstruct the model from its contents alone. Validate references and port directions while loading the model.

## Acceptance criteria

- [ ] Round-trip a diagram with two instances of one definition, a parameter override, a nonzero initial value, and an output connected to two inputs. The reconstructed diagram preserves each of them.
- [ ] Loading a dangling port, a connection to an output, or two drivers for one input identifies the offending connection.
- [ ] Build the library and run the round-trip tests from a clean checkout using the commands recorded in [AGENTS.md](../AGENTS.md#verification).
