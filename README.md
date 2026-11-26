# rt-sym

rt-sym is a simulator for control systems described by differential equations. A local server runs the model and exposes an API for building diagrams and controlling experiments. A Python script can run an experiment headlessly, and a browser can connect to observe its signals live.

The project is in the design stage. The first pilot follows a position controller from a change in its setpoint to the motion of a spring-mounted load.

- [Product design](docs/design.md) covers model authoring, simulation controls, numerical execution, and standalone export.
- [Pilot experiment](docs/pilot.md) gives the diagram, parameters, and expected results.
- [Task tracker](tasks/README.md) holds project tasks as Markdown files.
- [Agent instructions](AGENTS.md) describe how to work in this repository.

rt-sym uses the [MIT license](LICENSE).
