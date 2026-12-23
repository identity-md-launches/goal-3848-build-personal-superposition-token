// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PlaceRecords as R, IRecordWallet} from "../../src/records/PlaceRecords.sol";

interface RecordVm {
    function prank(address) external;
    function expectRevert(bytes4) external;
    function chainId(uint256) external;
    function warp(uint256) external;
    function addr(uint256) external returns (address);
    function sign(uint256, bytes32) external returns (uint8, bytes32, bytes32);
    function expectEmit(bool, bool, bool, bool, address) external;
}

contract RecordHarness is R {
    mapping(uint256 => address) public ownerOf;
    mapping(uint256 => address) public claimantOf;
    mapping(uint256 => uint256) public ownershipEpoch;

    function move(uint256 id, address owner) public {
        ownerOf[id] = owner;
        ++ownershipEpoch[id];
    }

    function claim(uint256 id) external {
        claimantOf[id] = msg.sender;
        move(id, msg.sender);
    }
}

contract RecordValidator is IRecordWallet {
    bytes32 public approved;

    function approve(bytes32 hash) external {
        approved = hash;
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        return hash == approved && keccak256(signature) == keccak256("yes")
            ? IRecordWallet.isValidSignature.selector
            : bytes4(0xffffffff);
    }
}

contract PlaceRecordsTest {
    RecordVm constant vm = RecordVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    RecordHarness seat;
    bytes constant WEB = "did:web:place.example";
    bytes constant PLC = "did:plc:abcdefghijklmnopqrstuv23";
    address constant OTHER = address(1234);
    uint256 constant KEY = 773;
    uint256 deadline;

    function setUp() public {
        vm.chainId(11155111);
        deadline = block.timestamp + 100;
        seat = new RecordHarness();
        seat.claim(1);
        seat.updateRecord(1, R.Action.AssertDID, WEB);
    }

    function wallet(uint256 key, uint256 replaces) private returns (R.Wallet memory) {
        return R.Wallet(block.chainid, vm.addr(key), address(0), address(0), 0, keccak256("source"), replaces);
    }

    function sign(R.Wallet memory w) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(KEY, seat.walletDigest(1, w, deadline));
        return abi.encodePacked(r, s, v);
    }

    function check(uint256 epoch, uint256 revision, bytes memory did) private view returns (bytes32 hash) {
        (uint8 ver, uint256 e, uint256 rev, bytes32 head, string memory value, bool live) = seat.currentRecord(1);
        require(ver == 1 && e == epoch && rev == revision && live == (did.length != 0));
        require(keccak256(bytes(value)) == keccak256(did));
        return head;
    }

    function testHistory() public {
        bytes32 prev = check(1, 1, WEB);
        seat.updateRecord(1, R.Action.RotateSigner, abi.encode(keccak256("signer")));
        seat.updateRecord(1, R.Action.RelocatePDS, abi.encode(keccak256("endpoint")));
        seat.updateRecord(1, R.Action.AssertDID, PLC);
        bytes32 head = check(1, 4, PLC);
        require(head != prev);
        seat.updateRecord(1, R.Action.Disable, "");
        bytes32 disabled = check(1, 5, "");
        require(
            disabled
                == keccak256(
                    abi.encode(
                        block.chainid,
                        address(seat),
                        uint256(1),
                        uint256(1),
                        uint256(5),
                        head,
                        address(this),
                        R.Action.Disable,
                        bytes("")
                    )
                )
        );
        vm.expectRevert(R.InvalidRecord.selector);
        seat.updateRecord(1, R.Action.AssertDID, WEB);
        seat.updateRecord(1, R.Action.Recover, WEB);
        check(1, 6, WEB);
    }

    function testOwnerAndClaimRequired() public {
        seat.move(2, address(this));
        vm.expectRevert(R.RecordOwnerRequired.selector);
        seat.updateRecord(2, R.Action.AssertDID, PLC);
        vm.expectRevert(R.RecordOwnerRequired.selector);
        vm.prank(OTHER);
        seat.updateRecord(1, R.Action.Disable, "");
        R.Wallet memory w = wallet(KEY, 0);
        bytes memory sig = sign(w);
        vm.expectRevert(R.RecordOwnerRequired.selector);
        vm.prank(OTHER);
        seat.bindWallet(1, w, deadline, sig);
        vm.expectRevert(R.InvalidRecord.selector);
        seat.updateRecord(1, R.Action.BindWallet, abi.encode(w));
    }

    function testTransferBackAndNewOwnerRecovery() public {
        R.Wallet memory w = wallet(KEY, 0);
        bytes memory sig = sign(w);
        bytes32 head = check(1, 1, WEB);
        seat.move(1, OTHER);
        require(check(2, 1, "") == head);
        vm.expectRevert(R.RecordOwnerRequired.selector);
        seat.updateRecord(1, R.Action.Recover, PLC);
        seat.move(1, address(this));
        require(check(3, 1, "") == head);
        vm.expectRevert(R.InvalidRecord.selector);
        seat.bindWallet(1, w, deadline, sig);
        seat.updateRecord(1, R.Action.Recover, PLC);
        reject(w, sig);
        seat.move(1, OTHER);
        vm.prank(OTHER);
        seat.updateRecord(1, R.Action.Recover, WEB);
        check(4, 3, WEB);
    }

    function bad(bytes memory did) private {
        vm.expectRevert(R.InvalidRecord.selector);
        seat.updateRecord(1, R.Action.AssertDID, did);
    }

    function testMalformed() public {
        bad("");
        bad("did:ethr:example");
        bad("did:plc:abc");
        bad("did:plc:abcdefghijklmnopqrstuv18");
        bad("did:web:example.");
        bad("did:web:-bad.example");
        bad("did:web:foo..example");
        bad("did:web:example.org/path");
        bad("did:web:example.org#key");
        vm.expectRevert(R.InvalidRecord.selector);
        seat.updateRecord(1, R.Action.RotateSigner, abi.encode(uint256(0)));
        vm.expectRevert(R.InvalidRecord.selector);
        seat.updateRecord(1, R.Action.RelocatePDS, "url");
    }

    function reject(R.Wallet memory w, bytes memory sig) private {
        vm.expectRevert(R.InvalidWalletConsent.selector);
        seat.bindWallet(1, w, deadline, sig);
    }

    function testWrongDomainsAndExpiry() public {
        R.Wallet memory w = wallet(KEY, 0);
        vm.chainId(1);
        bytes memory foreign = sign(w);
        vm.chainId(11155111);
        reject(w, foreign);
        bytes memory sig = sign(w);
        seat.claim(2);
        seat.updateRecord(2, R.Action.AssertDID, WEB);
        vm.expectRevert(R.InvalidWalletConsent.selector);
        seat.bindWallet(2, w, deadline, sig);
        RecordHarness second = new RecordHarness();
        second.claim(1);
        second.updateRecord(1, R.Action.AssertDID, WEB);
        vm.expectRevert(R.InvalidWalletConsent.selector);
        second.bindWallet(1, w, deadline, sig);
        w.salt = bytes32(uint256(1));
        reject(w, sig);
        w.salt = 0;
        reject(w, "");
        vm.warp(deadline + 1);
        reject(w, sig);
    }

    function testReplayAndReplacement() public {
        R.Wallet memory w = wallet(KEY, 0);
        bytes memory sig = sign(w);
        seat.bindWallet(1, w, deadline, sig);
        vm.expectRevert(R.InvalidRecord.selector);
        seat.bindWallet(1, w, deadline, sig);
        w.replaces = 2;
        reject(w, sig);
        seat.bindWallet(1, w, deadline, sign(w));
        vm.expectRevert(R.InvalidRecord.selector);
        seat.bindWallet(1, w, deadline, sig);
        seat.updateRecord(1, R.Action.Recover, PLC);
        w.replaces = 3;
        vm.expectRevert(R.InvalidRecord.selector);
        seat.bindWallet(1, w, deadline, sig);
        w.replaces = 0;
        reject(w, sig);
    }

    function testConcurrentWalletsAndContractConsent() public {
        R.Wallet memory w = wallet(KEY, 0);
        seat.bindWallet(1, w, deadline, sign(w));
        RecordValidator validator = new RecordValidator();
        w.account = address(validator);
        w.registry = OTHER;
        w.implementation = address(validator);
        validator.approve(seat.walletDigest(1, w, deadline));
        reject(w, "no");
        seat.bindWallet(1, w, deadline, "yes");
        w.replaces = 2;
        vm.expectRevert(R.InvalidRecord.selector);
        seat.bindWallet(1, w, deadline, "yes");
        check(1, 3, WEB);
    }

    function testWalletEvent() public {
        R.Wallet memory w = wallet(KEY, 0);
        bytes memory sig = sign(w);
        bytes memory data = abi.encode(w, deadline);
        bytes32 prev = check(1, 1, WEB);
        bytes32 next = keccak256(
            abi.encode(
                block.chainid,
                address(seat),
                uint256(1),
                uint256(1),
                uint256(2),
                prev,
                address(this),
                R.Action.BindWallet,
                data
            )
        );
        vm.expectEmit(true, true, true, true, address(seat));
        emit R.SeatRecord(1, 1, 2, block.chainid, address(seat), address(this), prev, next, R.Action.BindWallet, data);
        seat.bindWallet(1, w, deadline, sig);
        require(check(1, 2, WEB) == next);
    }
}
