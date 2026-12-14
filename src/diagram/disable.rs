//! Disabled placement boundaries in the otherwise unchanged structural graph.

use super::{
    qualify, Compiler, DisabledMode, Leaf, LeafInput, OutputPort, Ports, RoutedDependency, Shape,
};
use crate::blocks::BlockError;
use std::collections::BTreeMap;
use std::num::NonZeroUsize;

impl Compiler<'_> {
    pub(super) fn disabled_boundary(&mut self, path: &[String]) -> usize {
        let leaf = self.leaves.len();
        self.leaves.push(Leaf {
            path: path.to_vec(),
            block: None,
            parameter_refs: BTreeMap::new(),
            bypass: false,
            inputs: BTreeMap::new(),
            states: BTreeMap::new(),
        });
        leaf
    }

    pub(super) fn boundary_outputs(
        &mut self,
        leaf: usize,
        path: &[String],
        name: &str,
        shape: Shape,
    ) -> Result<OutputPort, BlockError> {
        match shape {
            Shape::Scalar => Ok(OutputPort::Scalar(self.add_output(
                leaf,
                qualify(path, name),
                None,
                None,
            )?)),
            Shape::Vector(width) => (0..width)
                .map(|index| {
                    let slot = self.add_output(
                        leaf,
                        qualify(path, &super::lane_name(name, index)),
                        None,
                        NonZeroUsize::new(index + 1),
                    )?;
                    self.outputs[slot].physical_port = Some(name.to_owned());
                    Ok(slot)
                })
                .collect::<Result<_, _>>()
                .map(OutputPort::Vector),
        }
    }

    /// Validate each explicitly configured bypass, then connect only effective boundaries.
    pub(super) fn configure_disabled(
        &mut self,
        mode: DisabledMode,
        path: &[String],
        mut ports: Ports,
        boundary: Option<usize>,
    ) -> Result<Ports, BlockError> {
        if mode == DisabledMode::Zero {
            return Ok(ports);
        }
        let mut inputs = ports.inputs.iter_mut();
        let mut outputs = ports.outputs.iter();
        let (Some((input, inlet)), Some((output, outlet)), None, None) =
            (inputs.next(), outputs.next(), inputs.next(), outputs.next())
        else {
            return Err(BlockError::new(format!(
                "bypass at {path:?} requires exactly one input and one output"
            )));
        };
        let shape = outlet.shape();
        if inlet.shape != Some(shape) {
            let input_shape = inlet
                .shape
                .map_or_else(|| "flexible".into(), |shape| shape.to_string());
            return Err(BlockError::new(format!(
                "bypass cannot forward input {} ({input_shape}) to output {} ({shape})",
                qualify(path, input),
                qualify(path, output)
            )));
        }
        let Some(leaf) = boundary else {
            return Ok(ports);
        };
        self.leaves[leaf].bypass = true;
        inlet.targets.clear();
        for (lane, &slot) in outlet.slots().iter().enumerate() {
            let (name, physical_port, vector_lane) = match shape {
                Shape::Scalar => (input.clone(), None, None),
                Shape::Vector(_) => (
                    super::lane_name(input, lane),
                    Some(input.clone()),
                    NonZeroUsize::new(lane + 1),
                ),
            };
            inlet.targets.push(LeafInput {
                leaf,
                name: name.clone(),
                lane,
            });
            self.outputs[slot].routing = Some(RoutedDependency {
                input: name,
                physical_port,
                vector_lane,
            });
        }
        Ok(ports)
    }
}
