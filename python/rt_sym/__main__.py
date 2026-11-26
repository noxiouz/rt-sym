"""Run the constant-input integrator example over the simulation server."""

import argparse

from . import Client, ClientError, Diagram


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    endpoint = parser.add_mutually_exclusive_group(required=True)
    endpoint.add_argument(
        "--base-url", help="HTTP server origin, for example http://127.0.0.1:8080"
    )
    endpoint.add_argument("--socket-path", help="Unix-domain socket path")
    parser.add_argument("--model", required=True, help="path to save and reopen the example model")
    args = parser.parse_args()

    diagram = Diagram()
    diagram.add_builtin("source", "constant", parameters={"value": 2})
    diagram.add_builtin("integrator", "integrator", inputs=["u"], initial_state={"x": 0})
    diagram.root.add_instance("source", "source")
    diagram.root.add_instance("integral", "integrator")
    diagram.root.connect(("source", "y"), ("integral", "u"))

    try:
        diagram.save(args.model)
        client = Client(base_url=args.base_url, socket_path=args.socket_path)
        run = client.create_run(Diagram.load(args.model), step_size=0.001)
        completed = run.advance(3000)
        accepted = run.sample(3000, generation=completed.generation)
        integral = accepted.signal("integral", "y")
        if abs(accepted.time - 3.0) > 1e-6 or abs(integral - 6.0) > 1e-6:
            raise ValueError(
                f"expected time 3 and integral 6, received {accepted.time} and {integral}"
            )
    except (ClientError, OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(f"time={accepted.time:.9f} integral={integral:.9f}")


if __name__ == "__main__":
    main()
