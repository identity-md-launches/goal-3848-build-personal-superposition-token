// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PlaceAccount} from "./PlaceAccount.sol";

/// @notice A collection-owned CREATE2 deployer, created with the collection itself.
/// @dev This is not an ERC-6551 registry and cannot deploy for a caller other than its collection.
contract PlaceAccountFactory {
    address public immutable collection;
    uint256 public immutable chainId;

    error OnlyCollection();
    error WrongChain();

    constructor(address collection_, uint256 chainId_) {
        collection = collection_;
        chainId = chainId_;
    }

    function accountSalt(uint256 id) public view returns (bytes32) {
        return keccak256(abi.encode("PST_PLACE_ACCOUNT_V1", chainId, collection, id));
    }

    function accountOf(uint256 id) public view returns (address) {
        bytes32 salt = accountSalt(id);
        bytes32 initHash =
            keccak256(abi.encodePacked(type(PlaceAccount).creationCode, abi.encode(chainId, collection, id, salt)));
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, initHash)))));
    }

    function deploy(uint256 id) external returns (address account) {
        if (msg.sender != collection) revert OnlyCollection();
        if (block.chainid != chainId) revert WrongChain();
        bytes32 salt = accountSalt(id);
        account = address(new PlaceAccount{salt: salt}(chainId, collection, id, salt));
    }
}
