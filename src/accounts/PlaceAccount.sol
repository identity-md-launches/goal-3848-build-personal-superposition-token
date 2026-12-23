// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice The only collection surface a place account trusts.
interface IPlaceAccountCollection {
    function ownerOf(uint256 id) external view returns (address);
    function claimantOf(uint256 id) external view returns (address);
    function ownershipEpoch(uint256 id) external view returns (uint256);
}

interface IERC6551PlaceAccount {
    function token() external view returns (uint256 chainId, address tokenContract, uint256 tokenId);
    function state() external view returns (uint256);
    function isValidSigner(address signer, bytes calldata context) external view returns (bytes4);
}

interface IERC6551PlaceExecutable {
    function execute(address to, uint256 value, bytes calldata data, uint8 operation)
        external
        payable
        returns (bytes memory);
}

/// @notice Non-proxy, token-bound CALL wallet. Each instance has immutable token coordinates.
contract PlaceAccount is IERC6551PlaceAccount, IERC6551PlaceExecutable {
    bytes4 internal constant ERC1271_MAGIC = 0x1626ba7e;
    bytes4 internal constant ERC6551_SIGNER_MAGIC = IERC6551PlaceAccount.isValidSigner.selector;
    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant NAME_HASH = keccak256("PST Place Account");
    bytes32 internal constant VERSION_HASH = keccak256("1");
    bytes32 internal constant EXECUTION_TYPEHASH = keccak256(
        "Execution(uint256 tokenChainId,address tokenContract,uint256 tokenId,uint256 ownershipEpoch,uint256 nonce,address to,uint256 value,bytes32 dataHash,uint8 operation,uint256 deadline)"
    );
    bytes32 internal constant VALIDATION_TYPEHASH = keccak256(
        "Validation(uint256 tokenChainId,address tokenContract,uint256 tokenId,uint256 ownershipEpoch,bytes32 hash)"
    );
    // secp256k1n / 2. Rejects ECDSA malleability.
    uint256 internal constant HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    uint256 public immutable tokenChainId;
    address public immutable collection;
    uint256 public immutable tokenId;
    uint256 public immutable accountChainId;
    address public immutable creator;
    bytes32 public immutable salt;
    bytes32 public immutable provenance;
    address public immutable activationClaimant;
    address public immutable activationOwner;
    uint256 public immutable activationEpoch;
    uint256 public immutable activationBlock;
    uint256 public nonce;

    struct Binding {
        uint256 tokenChainId;
        address collection;
        uint256 tokenId;
        uint256 accountChainId;
        address account;
        address creator;
        address implementation;
        bytes32 salt;
        bytes32 provenance;
    }

    error ControlUnavailable();
    error NotCurrentOwner();
    error InvalidSignature();
    error SignatureExpired();
    error UnsupportedOperation();
    error CallFailed(bytes reason);

    event FundsReceived(address indexed sender, uint256 amount);
    event CallExecuted(
        address indexed target,
        uint256 value,
        bytes32 indexed dataHash,
        uint256 indexed nonce,
        uint256 ownershipEpoch,
        bool bySignature,
        bytes32 returnHash
    );

    constructor(uint256 tokenChainId_, address collection_, uint256 tokenId_, bytes32 salt_) {
        tokenChainId = tokenChainId_;
        collection = collection_;
        tokenId = tokenId_;
        accountChainId = block.chainid;
        creator = msg.sender;
        salt = salt_;
        IPlaceAccountCollection c = IPlaceAccountCollection(collection_);
        address claimant = c.claimantOf(tokenId_);
        address seatOwner = c.ownerOf(tokenId_);
        uint256 epoch = c.ownershipEpoch(tokenId_);
        // The claimant is zero for a place that was never claimed.
        require(seatOwner != address(0) && epoch != 0, "inactive place");
        activationClaimant = claimant;
        activationOwner = seatOwner;
        activationEpoch = epoch;
        activationBlock = block.number;
        provenance = keccak256(
            abi.encode(
                "PST_PLACE_ACCOUNT_V1",
                tokenChainId_,
                collection_,
                tokenId_,
                address(this),
                msg.sender,
                claimant,
                seatOwner,
                epoch,
                block.number
            )
        );
    }

    receive() external payable {
        emit FundsReceived(msg.sender, msg.value);
    }

    function token() external view returns (uint256, address, uint256) {
        return (tokenChainId, collection, tokenId);
    }

    function binding() external view returns (Binding memory) {
        return Binding(
            tokenChainId, collection, tokenId, accountChainId, address(this), creator, address(this), salt, provenance
        );
    }

    /// @dev The implementation field is this account: there is no proxy or registry.
    function implementation() external view returns (address) {
        return address(this);
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7 || interfaceId == type(IERC6551PlaceAccount).interfaceId
            || interfaceId == type(IERC6551PlaceExecutable).interfaceId || interfaceId == ERC1271_MAGIC
            || interfaceId == 0x150b7a02 || interfaceId == 0x4e2312e0;
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return 0x150b7a02;
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return 0xf23a6e61;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return 0xbc197c81;
    }

    function control()
        public
        view
        returns (address seatOwner, address originalClaimant, uint256 epoch, bool available)
    {
        if (block.chainid != tokenChainId || block.chainid != accountChainId) {
            return (address(0), address(0), 0, false);
        }
        IPlaceAccountCollection c = IPlaceAccountCollection(collection);
        try c.ownerOf(tokenId) returns (address foundOwner) {
            seatOwner = foundOwner;
        } catch {
            return (address(0), address(0), 0, false);
        }
        try c.claimantOf(tokenId) returns (address foundClaimant) {
            originalClaimant = foundClaimant;
        } catch {
            return (address(0), address(0), 0, false);
        }
        try c.ownershipEpoch(tokenId) returns (uint256 foundEpoch) {
            epoch = foundEpoch;
        } catch {
            return (address(0), address(0), 0, false);
        }
        available = seatOwner != address(0) && epoch != 0;
    }

    function owner() external view returns (address) {
        (address seatOwner,,, bool available) = control();
        return available ? seatOwner : address(0);
    }

    /// @dev A hash of execution nonce and collection ownership epoch; changes on both kinds of transition.
    function state() external view returns (uint256) {
        (,, uint256 epoch,) = control();
        return uint256(keccak256(abi.encode(epoch, nonce)));
    }

    /// @dev context MUST be abi.encode(current ownershipEpoch), including for a contract owner.
    function isValidSigner(address signer, bytes calldata context) external view returns (bytes4) {
        (address seatOwner,, uint256 epoch, bool available) = control();
        if (available && signer == seatOwner && context.length == 32 && abi.decode(context, (uint256)) == epoch) {
            return ERC6551_SIGNER_MAGIC;
        }
        return bytes4(0);
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
    }

    function executionDigest(address to, uint256 value, bytes calldata data, uint256 deadline)
        external
        view
        returns (bytes32)
    {
        (,, uint256 epoch, bool available) = control();
        if (!available) revert ControlUnavailable();
        return _executionDigest(to, value, keccak256(data), epoch, nonce, deadline);
    }

    function validationDigest(bytes32 hash) external view returns (bytes32) {
        (,, uint256 epoch, bool available) = control();
        if (!available) revert ControlUnavailable();
        return _validationDigest(hash, epoch);
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        (address seatOwner,, uint256 epoch, bool available) = control();
        if (available && _validOwnerSignature(seatOwner, _validationDigest(hash, epoch), signature)) {
            return ERC1271_MAGIC;
        }
        return bytes4(0xffffffff);
    }

    function execute(address to, uint256 value, bytes calldata data, uint8 operation)
        external
        payable
        returns (bytes memory)
    {
        (address seatOwner,, uint256 epoch, bool available) = control();
        if (!available) revert ControlUnavailable();
        if (msg.sender != seatOwner) revert NotCurrentOwner();
        return _call(to, value, data, operation, epoch, false);
    }

    function executeWithSignature(
        address to,
        uint256 value,
        bytes calldata data,
        uint256 deadline,
        bytes calldata signature
    ) external payable returns (bytes memory) {
        (address seatOwner,, uint256 epoch, bool available) = control();
        if (!available) revert ControlUnavailable();
        if (block.timestamp > deadline) revert SignatureExpired();
        bytes32 digest = _executionDigest(to, value, keccak256(data), epoch, nonce, deadline);
        if (!_validOwnerSignature(seatOwner, digest, signature)) revert InvalidSignature();
        (address nowOwner,, uint256 nowEpoch, bool stillAvailable) = control();
        if (!stillAvailable || nowOwner != seatOwner || nowEpoch != epoch) revert ControlUnavailable();
        return _call(to, value, data, 0, epoch, true);
    }

    function _call(address to, uint256 value, bytes calldata data, uint8 operation, uint256 epoch, bool bySignature)
        internal
        returns (bytes memory result)
    {
        if (operation != 0) revert UnsupportedOperation();
        uint256 nextNonce = ++nonce;
        (bool success, bytes memory returned) = to.call{value: value}(data);
        if (!success) revert CallFailed(returned);
        emit CallExecuted(to, value, keccak256(data), nextNonce, epoch, bySignature, keccak256(returned));
        return returned;
    }

    function _executionDigest(
        address to,
        uint256 value,
        bytes32 dataHash,
        uint256 epoch,
        uint256 currentNonce,
        uint256 deadline
    ) internal view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                EXECUTION_TYPEHASH,
                tokenChainId,
                collection,
                tokenId,
                epoch,
                currentNonce,
                to,
                value,
                dataHash,
                uint8(0),
                deadline
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }

    function _validationDigest(bytes32 hash, uint256 epoch) internal view returns (bytes32) {
        bytes32 structHash = keccak256(abi.encode(VALIDATION_TYPEHASH, tokenChainId, collection, tokenId, epoch, hash));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }

    function _validOwnerSignature(address seatOwner, bytes32 digest, bytes calldata signature)
        internal
        view
        returns (bool)
    {
        if (seatOwner.code.length != 0) {
            bytes memory input = abi.encodeWithSelector(ERC1271_MAGIC, digest, signature);
            bytes memory output = new bytes(32);
            bool ok;
            uint256 size;
            assembly {
                ok := staticcall(50000, seatOwner, add(input, 32), mload(input), add(output, 32), 32)
                size := returndatasize()
            }
            return ok && size >= 4 && bytes4(bytes32(output)) == ERC1271_MAGIC;
        }
        if (signature.length != 65) return false;
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (uint256(s) == 0 || uint256(s) > HALF_ORDER || (v != 27 && v != 28)) return false;
        address recovered = ecrecover(digest, v, r, s);
        return recovered != address(0) && recovered == seatOwner;
    }
}
