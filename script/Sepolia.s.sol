// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Place} from "../src/Place.sol";

/// @notice Stand-in for an external launch factory. Rehearsal only: it is not the release factory.
contract RehearsalFactory {
    error CreationFailed();

    /// Returns the new address, or reverts with the constructor's own revert data.
    function deploy(bytes32 salt, bytes memory initCode) external returns (address created) {
        assembly {
            created := create2(0, add(initCode, 32), mload(initCode), salt)
            if iszero(created) {
                returndatacopy(0, 0, returndatasize())
                if returndatasize() { revert(0, returndatasize()) }
            }
        }
        if (created == address(0)) revert CreationFailed();
    }
}

/// @notice Non-broadcasting rehearsal of the Sepolia release of Place.
/// @dev Deliberately has no broadcast cheatcode, key, RPC or file access, so nothing can be sent or recorded.
contract SepoliaRehearsal {
    uint256 public constant CHAIN_ID = 11155111;
    address public constant TREASURY = 0x4e0fA57Bde726079356537E2F34d671E9F41ADbc;
    bytes32 public constant ROOT = 0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8;
    /// Simulation salt. It is not a launch setting.
    bytes32 public constant REHEARSAL_SALT = keccak256("pst.sepolia.rehearsal");

    error WrongChain(uint256 actual);
    error WrongRoot(bytes32 actual);

    struct Estimate {
        uint256 initCodeBytes; // creation code plus the 32-byte constructor argument
        uint256 runtimeBytes;
        uint256 createGas; // measured around the creation (direct) or the factory call
        uint256 intrinsicGas; // 21000 plus transaction calldata
        uint256 transactionGas; // createGas + intrinsicGas, an estimate
    }

    function guard(bytes32 root_) public view {
        if (block.chainid != CHAIN_ID) revert WrongChain(block.chainid);
        // The root must be the pinned one and the one-member tree of the treasury (empty proof).
        if (root_ != ROOT || root_ != keccak256(abi.encodePacked(TREASURY))) revert WrongRoot(root_);
    }

    function initCode(bytes32 root_) public pure returns (bytes memory) {
        return abi.encodePacked(type(Place).creationCode, abi.encode(root_));
    }

    function deployDirect(bytes32 root_) public returns (Place) {
        guard(root_);
        return new Place(root_);
    }

    function deployViaFactory(RehearsalFactory factory, bytes32 root_) public returns (Place) {
        guard(root_);
        return Place(factory.deploy(REHEARSAL_SALT, initCode(root_)));
    }

    /// @notice `forge script` entry point: simulate both routes and return estimates, never addresses.
    /// @dev Run with `--no-isolate`; isolation counts intrinsic gas inside `createGas` and so twice in the total.
    function run() external returns (Estimate memory direct, Estimate memory viaFactory) {
        guard(ROOT);
        bytes memory code = initCode(ROOT);

        uint256 before = gasleft();
        Place a = new Place(ROOT);
        direct = _estimate(code.length, address(a).code.length, before - gasleft(), code);

        RehearsalFactory factory = new RehearsalFactory();
        bytes memory input = abi.encodeCall(RehearsalFactory.deploy, (REHEARSAL_SALT, code));
        before = gasleft();
        address b = factory.deploy(REHEARSAL_SALT, code);
        viaFactory = _estimate(code.length, b.code.length, before - gasleft(), input);
    }

    function _estimate(uint256 initBytes, uint256 runtimeBytes, uint256 used, bytes memory txData)
        private
        pure
        returns (Estimate memory)
    {
        uint256 intrinsic = 21000;
        for (uint256 i; i < txData.length; ++i) {
            intrinsic += txData[i] == 0 ? 4 : 16;
        }
        return Estimate(initBytes, runtimeBytes, used, intrinsic, used + intrinsic);
    }
}
