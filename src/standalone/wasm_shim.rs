
// The ES module owns this scratch space. It uses the existing ABI for model
// operations and only needs aligned storage for the ABI's out arguments.
#[repr(C, align(8))]
struct WasmScratch([u8; 16]);

static mut WASM_SCRATCH: WasmScratch = WasmScratch([0; 16]);

#[no_mangle]
pub extern "C" fn rt_sym_wasm_abi_version() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn rt_sym_wasm_scratch() -> *mut u8 {
    // No references to mutable static memory are created.
    unsafe { std::ptr::addr_of_mut!(WASM_SCRATCH.0).cast() }
}
