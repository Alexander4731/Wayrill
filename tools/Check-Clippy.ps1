# Both native checks and core integration use the same lint policy.
$ErrorActionPreference = 'Stop'
& cargo clippy @args --all-targets -- -D warnings `
    -D clippy::significant_drop_in_scrutinee `
    -D clippy::cast_possible_truncation `
    -D unsafe_op_in_unsafe_fn `
    -D clippy::undocumented_unsafe_blocks `
    -D clippy::path_buf_push_overwrite `
    -D clippy::read_zero_byte_vec `
    -D clippy::fallible_impl_from `
    -D clippy::suspicious_operation_groupings `
    -D clippy::large_futures `
    -D clippy::large_stack_frames
if ($LASTEXITCODE) { throw "Clippy failed for $args" }
