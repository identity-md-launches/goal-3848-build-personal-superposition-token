// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Place, IPlaceReceiver} from "../../src/Place.sol";

import {PlaceAccount} from "../../src/accounts/PlaceAccount.sol";
import {PlaceAccounts} from "../../src/accounts/PlaceAccounts.sol";

interface Vm {
    function pauseGasMetering() external;
    function resumeGasMetering() external;
    function expectRevert(bytes calldata) external;
    function addr(uint256) external returns (address);
    function sign(uint256, bytes32) external returns (uint8, bytes32, bytes32);
    function getNonce(address) external view returns (uint64);
    function computeCreateAddress(address, uint256) external pure returns (address);
    function prank(address) external;
    function expectRevert(bytes4) external;
    function expectEmit(bool, bool, bool, bool) external;
    function deal(address, uint256) external;
    function chainId(uint256) external;
    function toString(address) external pure returns (string memory);
    function toLowercase(string calldata) external pure returns (string memory);
    function toBase64(bytes calldata) external pure returns (string memory);
}

abstract contract Fixture {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant A = 0x4e0fA57Bde726079356537E2F34d671E9F41ADbc;
    address constant B = address(0xb01);
    address constant C = address(0xc01);
    bytes32 constant ROOT = 0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8;
    Place p;
    bytes32[] empty;

    function setUp() public {
        vm.chainId(11155111);
        p = new Place(ROOT);
    }

    function leaf(address a) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(a));
    }

    function pair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(bytes.concat(a, b)) : keccak256(bytes.concat(b, a));
    }

    function take() internal {
        vm.prank(A);
        require(p.claim(empty) == 1);
    }
}

contract PlaceTest is Fixture {
    event Transfer(address indexed from, address indexed to, uint256 indexed id);
    event Claimed(address indexed account, uint256 indexed id);
    event ConsecutiveTransfer(uint256 indexed first, uint256 last, address indexed from, address indexed to);

    function testDeployment() public {
        vm.expectRevert(Place.InvalidRoot.selector);
        new Place(0);
        address expected = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectEmit(true, true, true, true);
        emit ConsecutiveTransfer(1, 3000, address(0), expected);
        Place q = new Place(ROOT);
        require(q.totalSupply() == 3000 && q.balanceOf(address(q)) == 3000 && q.nextId() == 1);
        for (uint256 i = 1; i <= 3000; ++i) {
            require(q.ownerOf(i) == address(q));
        }
        vm.expectRevert(Place.InvalidId.selector);
        q.ownerOf(0);
        vm.expectRevert(Place.InvalidId.selector);
        q.ownerOf(3001);
        vm.expectRevert(Place.InvalidId.selector);
        q.tokenURI(type(uint256).max);
        vm.expectRevert(Place.InvalidId.selector);
        q.receiptOf(0);
        vm.expectRevert(Place.InvalidAddress.selector);
        q.balanceOf(address(0));
        require(
            q.supportsInterface(0x01ffc9a7) && q.supportsInterface(0x80ac58cd) && q.supportsInterface(0x5b5e139f)
                && q.supportsInterface(0x2a55205a) && !q.supportsInterface(0xffffffff)
        );
    }

    function testSingleton() public {
        require(p.merkleRoot() == ROOT && ROOT == leaf(A) && p.isAllowed(A, empty) && !p.isAllowed(B, empty));
        vm.prank(B);
        vm.expectRevert(Place.InvalidProof.selector);
        p.claim(empty);
        vm.expectEmit(true, true, true, true);
        emit Transfer(address(p), A, 1);
        vm.expectEmit(true, true, false, true);
        emit Claimed(A, 1);
        take();
        require(p.claimed(A) && p.claimantOf(1) == A && p.ownerOf(1) == A && p.ownershipEpoch(1) == 1);
        vm.prank(A);
        vm.expectRevert(Place.AlreadyClaimed.selector);
        p.claim(empty);
    }

    function testMulti() public {
        bytes32 sibling = pair(leaf(C), leaf(address(this)));
        p = new Place(pair(pair(ROOT, leaf(B)), sibling));
        bytes32[] memory proof = new bytes32[](2);
        proof[0] = leaf(B);
        proof[1] = sibling;
        vm.prank(B);
        vm.expectRevert(Place.InvalidProof.selector);
        p.claim(proof);
        vm.prank(A);
        require(p.claim(proof) == 1);
        proof[0] = ROOT;
        proof[1] ^= bytes32(uint256(1));
        vm.prank(B);
        vm.expectRevert(Place.InvalidProof.selector);
        p.claim(proof);
        proof[1] = sibling;
        vm.prank(B);
        require(p.claim(proof) == 2);
        require(p.balanceOf(A) + p.balanceOf(B) + p.balanceOf(address(p)) == 3000 && p.nextId() == 3);
    }

    function testPermissions() public {
        vm.prank(address(p));
        vm.expectRevert(Place.Unauthorized.selector);
        p.transferFrom(address(p), B, 2);
        vm.expectRevert(Place.Unauthorized.selector);
        p.approve(B, 1);
        take();
        vm.prank(B);
        vm.expectRevert(Place.Unauthorized.selector);
        p.transferFrom(A, B, 1);
        vm.prank(A);
        vm.expectRevert(Place.InvalidAddress.selector);
        p.transferFrom(A, address(p), 1);
        vm.prank(A);
        vm.expectRevert(Place.InvalidAddress.selector);
        p.transferFrom(A, address(0), 1);
        vm.prank(A);
        p.setApprovalForAll(B, true);
        vm.prank(B);
        p.approve(C, 1);
        vm.prank(A);
        p.setApprovalForAll(B, false);
        vm.prank(B);
        vm.expectRevert(Place.Unauthorized.selector);
        p.transferFrom(A, B, 1);
        vm.prank(C);
        p.transferFrom(A, B, 1);
        require(p.getApproved(1) == address(0));
    }

    function funds() internal view {
        require(A.balance == 1 ether && B.balance == 2 ether && C.balance == 3 ether && address(p).balance == 0);
    }

    function testFreeTransfers() public {
        vm.deal(A, 1 ether);
        vm.deal(B, 2 ether);
        vm.deal(C, 3 ether);
        take();
        funds();
        vm.expectEmit(true, true, true, true);
        emit Transfer(A, B, 1);
        vm.prank(A);
        p.transferFrom(A, B, 1);
        funds();
        vm.prank(B);
        p.safeTransferFrom(B, C, 1);
        funds();
        vm.prank(C);
        p.approve(B, 1);
        vm.prank(B);
        p.transferFrom(C, A, 1);
        funds();
        vm.prank(A);
        p.setApprovalForAll(C, true);
        vm.prank(C);
        p.safeTransferFrom(A, B, 1, hex"1234");
        funds();
        require(p.ownerOf(1) == B && p.ownershipEpoch(1) == 5 && p.getApproved(1) == address(0));
    }

    function testFuzzSupply(uint64 moves) public {
        take();
        address[3] memory users = [A, B, C];
        address owner = A;
        for (uint256 i = 0; i < 16; ++i) {
            address to = users[moves % 3];
            moves >>= 4;
            vm.prank(owner);
            p.transferFrom(owner, to, 1);
            owner = to;
            require(
                p.totalSupply() == 3000 && p.balanceOf(address(p)) == 2999
                    && p.balanceOf(A) + p.balanceOf(B) + p.balanceOf(C) == 1
            );
            require(
                p.ownerOf(1) == owner && p.balanceOf(owner) == 1 && p.claimantOf(1) == A && p.ownershipEpoch(1) == i + 2
            );
        }
    }

    function testFuzzRoyalty(uint256 price) public view {
        (address recipient, uint256 amount) = p.royaltyInfo(1, price);
        require(recipient == A && amount == price / 50);
    }

    function testRoyaltyEdges() public view {
        testFuzzRoyalty(0);
        testFuzzRoyalty(49);
        testFuzzRoyalty(50);
        testFuzzRoyalty(type(uint256).max);
    }
}

contract ReceiptTest is Fixture, IPlaceReceiver {
    bool accept;
    bool revealBinding;

    function token() external view returns (uint256, address, uint256) {
        require(revealBinding && p.ownerOf(1) == address(this));
        return (block.chainid, address(p), 1);
    }

    function testRecheckAtActivation() public {
        p = new Place(leaf(address(this)));
        revealBinding = true;
        accept = true;
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.InvalidAccountRecipient.selector, 1, address(this)));
        p.claim(empty);
        require(!p.claimed(address(this)) && p.ownerOf(1) == address(p) && !p.isAccountActive(1));
    }

    function checkJson(string memory key) internal view returns (bytes32) {
        bytes memory json = abi.encodePacked(
            '{"id":1,"chainId":11155111,"collection":"',
            vm.toLowercase(vm.toString(address(p))),
            '","name":"place #1","tile":null,"address":null,"words":null,"$PLACE":1,"bound_key":',
            key,
            "}"
        );
        require(
            keccak256(bytes(p.tokenURI(1)))
                == keccak256(bytes(string.concat("data:application/json;base64,", vm.toBase64(json))))
        );
        require(p.receiptOf(1) == sha256(json));
        return sha256(json);
    }

    function testReceipts() public {
        bytes32 beforeClaim = checkJson("null");
        take();
        bytes32 afterClaim = checkJson('"0x4e0fa57bde726079356537e2f34d671e9f41adbc"');
        require(beforeClaim != afterClaim);
        vm.prank(A);
        p.transferFrom(A, B, 1);
        require(p.receiptOf(1) == afterClaim && p.claimantOf(1) == A && p.ownerOf(1) == B);
    }

    function testCallback() public {
        p = new Place(leaf(address(this)));
        vm.expectRevert(Place.UnsafeReceiver.selector);
        p.claim(empty);
        require(
            p.nextId() == 1 && !p.claimed(address(this)) && p.claimantOf(1) == address(0) && p.ownershipEpoch(1) == 0
                && p.balanceOf(address(p)) == 3000 && p.ownerOf(1) == address(p)
        );
        require(!p.isAccountActive(1) && p.accountOf(1).code.length == 0 && p.balanceOf(B) == 0);
        accept = true;
        require(p.claim(empty) == 1);
        require(p.ownerOf(1) == B && p.claimantOf(1) == address(this) && p.ownershipEpoch(1) == 2);
        require(PlaceAccount(payable(p.accountOf(1))).owner() == B);
    }

    function onERC721Received(address operator, address from, uint256 id, bytes calldata data)
        external
        returns (bytes4)
    {
        require(
            msg.sender == address(p) && operator == address(this) && from == address(p) && id == 1 && data.length == 0
        );
        require(p.ownerOf(id) == address(this) && p.nextId() == 2 && p.claimed(address(this)));
        (bool success, bytes memory reason) = address(p).call(abi.encodeCall(Place.claim, (empty)));
        require(!success && bytes4(reason) == Place.ReentrantClaim.selector);
        PlaceAccount wallet = PlaceAccount(payable(p.accountOf(id)));
        require(p.isAccountActive(id) && wallet.owner() == address(this));
        require(wallet.activationOwner() == address(this) && wallet.activationClaimant() == address(this));
        require(wallet.activationEpoch() == 1);
        p.transferFrom(address(this), B, id);
        return accept ? this.onERC721Received.selector : bytes4(0);
    }
}

contract ExhaustionTest is Fixture {
    function testAllClaims() public {
        bytes32[] memory tree = new bytes32[](8192);
        for (uint160 i = 4096; i < 8192; ++i) {
            tree[i] = leaf(address(i + 100000));
        }
        for (uint256 i = 4095; i > 0; --i) {
            tree[i] = pair(tree[2 * i], tree[2 * i + 1]);
        }
        p = new Place(tree[1]);
        bytes32[] memory proof = new bytes32[](12);
        // 3000 independent claims exceed the gas budget of a single Forge test.
        vm.pauseGasMetering();
        for (uint160 i = 4096; i <= 7096; ++i) {
            uint256 index = i;
            for (uint256 j = 0; j < 12; ++j) {
                proof[j] = tree[index ^ 1];
                index >>= 1;
            }
            address user = address(i + 100000);
            vm.prank(user);
            if (i == 7096) {
                vm.expectRevert(Place.SoldOut.selector);
                p.claim(proof);
            } else {
                require(p.claim(proof) == i - 4095);
                require(p.isAccountActive(i - 4095));
                require(p.ownerOf(i - 4095) == user && p.balanceOf(user) == 1);
            }
        }
        vm.resumeGasMetering();
        require(p.nextId() == 3001 && p.totalSupply() == 3000 && p.balanceOf(address(p)) == 0);
    }
}
