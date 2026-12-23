// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PlaceAccount, IERC6551PlaceAccount, IPlaceAccountCollection} from "./PlaceAccount.sol";

/// @notice Collection mixin. The host calls _activateAccount after claim effects and before ERC721 receiver
/// callbacks, or later for a place that was never claimed. A zero ownershipEpoch means nobody holds the place yet.
abstract contract PlaceAccounts {
    /// Account address to id. An entry can precede the account's creation.
    mapping(address => uint256) private _accountTokenId;
    uint256 public immutable accountDeploymentChainId = block.chainid;
    mapping(uint256 => address) public claimantOf;

    error AccountAlreadyActive(uint256 id);
    error AccountControlUnavailable(uint256 id);
    error InvalidAccountRecipient(uint256 id, address recipient);
    error AccountChainTooDeep();
    error WrongAccountChain();

    event AccountActivated(
        uint256 indexed tokenId,
        address indexed account,
        address indexed claimant,
        uint256 tokenChainId,
        address collection,
        uint256 accountChainId,
        address creator,
        address implementation,
        bytes32 salt,
        bytes32 provenance,
        uint256 ownershipEpoch
    );

    function ownerOf(uint256 id) public view virtual returns (address);

    function ownershipEpoch(uint256 id) public view virtual returns (uint256);

    function accountSalt(uint256 id) public view returns (bytes32) {
        return keccak256(abi.encode("PST_PLACE_ACCOUNT_V1", accountDeploymentChainId, address(this), id));
    }

    function accountOf(uint256 id) public view returns (address) {
        bytes32 salt = accountSalt(id);
        bytes32 initHash = keccak256(
            abi.encodePacked(
                type(PlaceAccount).creationCode, abi.encode(accountDeploymentChainId, address(this), id, salt)
            )
        );
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, initHash)))));
    }

    function isAccountActive(uint256 id) public view returns (bool) {
        address account = accountOf(id);
        return id != 0 && _accountTokenId[account] == id && account.code.length != 0;
    }

    /// @dev Lets the cycle check follow an account that does not exist yet.
    function _registerAccount(uint256 id, address account) internal {
        if (_accountTokenId[account] == 0) _accountTokenId[account] = id;
    }

    function _activateAccount(uint256 id) internal returns (address account) {
        if (block.chainid != accountDeploymentChainId) revert WrongAccountChain();
        if (id == 0 || isAccountActive(id)) revert AccountAlreadyActive(id);
        address claimant = claimantOf[id];
        address seatOwner = ownerOf(id);
        uint256 epoch = ownershipEpoch(id);
        if (seatOwner == address(0) || epoch == 0) revert AccountControlUnavailable(id);
        _checkRecipient(id, seatOwner);
        bytes32 salt = accountSalt(id);
        account = address(new PlaceAccount{salt: salt}(accountDeploymentChainId, address(this), id, salt));
        _accountTokenId[account] = id;
        _emitAccountActivated(id, account, claimant, salt, epoch);
    }

    function _emitAccountActivated(uint256 id, address account, address claimant, bytes32 salt, uint256 epoch) private {
        bytes32 provenance = PlaceAccount(payable(account)).provenance();
        emit AccountActivated(
            id,
            account,
            claimant,
            accountDeploymentChainId,
            address(this),
            accountDeploymentChainId,
            address(this),
            account,
            salt,
            provenance,
            epoch
        );
    }

    /// @dev Call before changing ownership on every claim/transfer. Also called during activation.
    function _checkRecipient(uint256 id, address to) internal view returns (address predicted) {
        predicted = accountOf(id);
        if (to == address(0) || to == predicted) revert InvalidAccountRecipient(id, to);
        address cursor = to;
        for (uint256 hops; hops < 32; ++hops) {
            uint256 parentId = _accountTokenId[cursor];
            address parentCollection = address(this);
            if (parentId == 0) {
                if (cursor.code.length == 0) return predicted;
                uint256 parentChain;
                bool ok;
                (ok, parentChain, parentCollection, parentId) = _readToken(cursor);
                if (!ok) return predicted;
                if (parentChain != block.chainid || parentCollection == address(0) || parentId == 0) {
                    revert AccountControlUnavailable(id);
                }
            }
            address next;
            if (parentCollection == address(this)) {
                // A foreign wallet can also bind to the token being moved.
                if (parentId == id) revert InvalidAccountRecipient(id, to);
                if (ownershipEpoch(parentId) == 0) {
                    revert AccountControlUnavailable(parentId);
                }
                next = ownerOf(parentId);
            } else {
                (bool ok, address foundOwner) = _readOwner(parentCollection, parentId);
                if (!ok) revert AccountControlUnavailable(id);
                next = foundOwner;
            }
            if (next == address(0)) revert AccountControlUnavailable(parentId);
            if (next == predicted) revert InvalidAccountRecipient(id, to);
            cursor = next;
        }
        revert AccountChainTooDeep();
    }

    function _readToken(address account)
        private
        view
        returns (bool ok, uint256 chain, address tokenCollection, uint256 id)
    {
        bytes memory input = abi.encodeWithSelector(IERC6551PlaceAccount.token.selector);
        bytes memory output = new bytes(96);
        uint256 size;
        assembly {
            ok := staticcall(50000, account, add(input, 32), mload(input), add(output, 32), 96)
            size := returndatasize()
        }
        if (!ok || size != 96) return (false, 0, address(0), 0);
        (chain, tokenCollection, id) = abi.decode(output, (uint256, address, uint256));
    }

    function _readOwner(address tokenCollection, uint256 id) private view returns (bool ok, address foundOwner) {
        bytes memory input = abi.encodeWithSelector(IPlaceAccountCollection.ownerOf.selector, id);
        bytes memory output = new bytes(32);
        uint256 size;
        assembly {
            ok := staticcall(50000, tokenCollection, add(input, 32), mload(input), add(output, 32), 32)
            size := returndatasize()
        }
        if (!ok || size != 32) return (false, address(0));
        foundOwner = abi.decode(output, (address));
    }
}
