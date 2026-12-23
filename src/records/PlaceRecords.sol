// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IRecordSeat {
    function ownerOf(uint256 id) external view returns (address);
    function claimantOf(uint256 id) external view returns (address);
    function ownershipEpoch(uint256 id) external view returns (uint256);
}

interface IRecordWallet {
    function isValidSignature(bytes32 digest, bytes calldata signature) external view returns (bytes4);
}

/// @notice Optional public seat assertions. No DID verification or delegation of control.
abstract contract PlaceRecords {
    enum Action {
        AssertDID,
        RotateSigner,
        RelocatePDS,
        Disable,
        Recover,
        BindWallet
    }

    struct Wallet {
        uint256 accountChain;
        address account;
        address registry;
        address implementation;
        bytes32 salt;
        bytes32 provenance;
        uint256 replaces;
    }

    struct Head {
        uint256 chain;
        uint256 epoch;
        uint256 revision;
        bytes32 hash;
        string did;
        uint256 start;
        mapping(uint256 => bool) active;
        mapping(bytes32 => uint256) latest;
    }

    mapping(uint256 => Head) private heads;

    error RecordOwnerRequired();
    error InvalidRecord();
    error InvalidWalletConsent();

    event SeatRecord(
        uint256 indexed id,
        uint256 indexed epoch,
        uint256 indexed revision,
        uint256 chain,
        address collection,
        address owner,
        bytes32 previous,
        bytes32 recordHash,
        Action action,
        bytes data
    );

    function currentRecord(uint256 id)
        external
        view
        returns (
            uint8 version,
            uint256 epoch,
            uint256 revision,
            bytes32 recordHash,
            string memory ownerAssertedDID,
            bool available
        )
    {
        Head storage h = heads[id];
        epoch = IRecordSeat(address(this)).ownershipEpoch(id);
        available = _live(h, epoch);
        return (1, epoch, h.revision, h.hash, available ? h.did : "", available);
    }

    function _live(Head storage h, uint256 epoch) private view returns (bool) {
        return h.start != 0 && h.epoch == epoch && h.chain == block.chainid;
    }

    function _ownerEpoch(uint256 id) private view returns (uint256 epoch) {
        IRecordSeat seat = IRecordSeat(address(this));
        epoch = seat.ownershipEpoch(id);
        if (epoch == 0 || seat.claimantOf(id) == address(0) || seat.ownerOf(id) != msg.sender) {
            revert RecordOwnerRequired();
        }
    }

    /// @dev Recovery starts a fresh set of associations, including after loss of signer.
    function updateRecord(uint256 id, Action action, bytes calldata data) external {
        uint256 epoch = _ownerEpoch(id);
        Head storage h = heads[id];
        bool live = _live(h, epoch);
        if (action == Action.Recover || action == Action.AssertDID) {
            if (action == Action.Recover ? h.revision == 0 : (!live && h.revision != 0)) revert InvalidRecord();
            _checkDID(data);
            if (!live || action == Action.Recover) h.start = h.revision + 1;
            h.did = string(data);
        } else {
            if (!live || action == Action.BindWallet) revert InvalidRecord();
            if (action == Action.Disable) {
                if (data.length != 0) revert InvalidRecord();
                h.start = 0;
            } else if (data.length != 32 || bytes32(data) == 0) {
                revert InvalidRecord();
            }
        }
        _append(id, epoch, action, data);
    }

    function walletDigest(uint256 id, Wallet calldata wallet, uint256 expiry) external view returns (bytes32) {
        return _digest(id, IRecordSeat(address(this)).ownershipEpoch(id), wallet, expiry);
    }

    function _digest(uint256 id, uint256 epoch, Wallet calldata wallet, uint256 expiry) private view returns (bytes32) {
        Head storage h = heads[id];
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("PlaceRecords"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
        bytes32 body = keccak256(
            abi.encode(
                keccak256(
                    "BindWallet(uint256 id,uint256 epoch,uint256 revision,bytes32 previous,bytes32 descriptor,uint256 expiry)"
                ),
                id,
                epoch,
                h.revision + 1,
                h.hash,
                keccak256(abi.encode(wallet)),
                expiry
            )
        );
        return keccak256(abi.encodePacked(hex"1901", domain, body));
    }

    function bindWallet(uint256 id, Wallet calldata w, uint256 expiry, bytes calldata signature) external {
        uint256 epoch = _ownerEpoch(id);
        Head storage h = heads[id];
        if (!_live(h, epoch) || w.accountChain == 0 || w.account == address(0) || w.provenance == 0) {
            revert InvalidRecord();
        }
        bytes32 key = keccak256(abi.encode(w.accountChain, w.account));
        uint256 prior = h.latest[key];
        if (w.replaces != 0 && (w.replaces < h.start || !h.active[w.replaces])) {
            revert InvalidRecord();
        }
        if (prior >= h.start && h.active[prior] && prior != w.replaces) revert InvalidRecord();
        if (block.timestamp > expiry || !_authorized(w, _digest(id, epoch, w, expiry), signature)) {
            revert InvalidWalletConsent();
        }
        if (w.replaces != 0) h.active[w.replaces] = false;
        h.latest[key] = h.revision + 1;
        _append(id, epoch, Action.BindWallet, abi.encode(w, expiry));
    }

    function _authorized(Wallet calldata w, bytes32 digest, bytes calldata sig) private view returns (bool) {
        if (w.account.code.length != 0) {
            return w.accountChain == block.chainid
                && IRecordWallet(w.account).isValidSignature(digest, sig) == IRecordWallet.isValidSignature.selector;
        }
        if (
            sig.length != 65
                || uint256(bytes32(sig[32:64])) > 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0
        ) return false;
        return ecrecover(digest, uint8(sig[64]), bytes32(sig[:32]), bytes32(sig[32:64])) == w.account;
    }

    function _append(uint256 id, uint256 epoch, Action action, bytes memory data) private {
        Head storage h = heads[id];
        h.chain = block.chainid;
        h.epoch = epoch;
        uint256 revision = ++h.revision;
        bytes32 previous = h.hash;
        bytes32 next = keccak256(
            abi.encode(block.chainid, address(this), id, epoch, revision, previous, msg.sender, action, data)
        );
        h.hash = next;
        if (action == Action.BindWallet) h.active[revision] = true;
        emit SeatRecord(id, epoch, revision, block.chainid, address(this), msg.sender, previous, next, action, data);
    }

    function _checkDID(bytes calldata d) private pure {
        if (d.length < 9 || d.length > 253) revert InvalidRecord();
        bool plc = bytes8(d) == "did:plc:";
        if (plc ? d.length != 32 : bytes8(d) != "did:web:") revert InvalidRecord();
        uint256 label = 8;
        bool dot;
        for (uint256 i = 8; i < d.length; ++i) {
            bytes1 c = d[i];
            if (c >= "a" && c <= "z") continue;
            if (plc) {
                if (c < "2" || c > "7") revert InvalidRecord();
            } else if (c == ".") {
                if (i == label || i - label > 63 || d[i - 1] == "-") revert InvalidRecord();
                dot = true;
                label = i + 1;
            } else if (!(c >= "0" && c <= "9") && !(c == "-" && i != label)) {
                revert InvalidRecord();
            }
        }
        if (
            !plc
                && (!dot
                    || label == d.length
                    || d.length - label > 63
                    || d[d.length - 1] == "-"
                    || d[label] < "a"
                    || d[label] > "z")
        ) {
            revert InvalidRecord();
        }
    }
}
