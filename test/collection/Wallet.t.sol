// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Fixture} from "./Place.t.sol";
import {Place} from "../../src/Place.sol";
import {PlaceAccount} from "../../src/accounts/PlaceAccount.sol";
import {PlaceAccounts} from "../../src/accounts/PlaceAccounts.sol";

contract WalletTest is Fixture {
    function testPredictionAndCreator() public {
        bytes32 salt = keccak256(abi.encode("PST_PLACE_ACCOUNT_V1", block.chainid, address(p), uint256(1)));
        bytes32 initHash = keccak256(
            abi.encodePacked(type(PlaceAccount).creationCode, abi.encode(block.chainid, address(p), uint256(1), salt))
        );
        address predicted =
            address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(p), salt, initHash)))));
        require(vm.getNonce(address(p)) == 1 && p.accountOf(1) == predicted && p.accountSalt(1) == salt);
        require(!p.isAccountActive(1) && predicted.code.length == 0);
        take();
        require(p.isAccountActive(1) && p.accountOf(1) == predicted && !p.isAccountActive(2));
        PlaceAccount.Binding memory b = PlaceAccount(payable(predicted)).binding();
        require(b.creator == address(p) && b.collection == address(p) && b.implementation == predicted);
        require(
            b.provenance
                == keccak256(
                    abi.encode(
                        "PST_PLACE_ACCOUNT_V1",
                        block.chainid,
                        address(p),
                        uint256(1),
                        predicted,
                        address(p),
                        A,
                        A,
                        uint256(1),
                        block.number
                    )
                )
        );
    }

    function testOperatorCycles() public {
        p = new Place(pair(ROOT, leaf(B)));
        bytes32[] memory proof = new bytes32[](1);
        proof[0] = leaf(B);
        vm.prank(A);
        p.claim(proof);
        proof[0] = ROOT;
        vm.prank(B);
        p.claim(proof);
        address first = p.accountOf(1);
        address second = p.accountOf(2);
        vm.prank(A);
        p.approve(C, 1);
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.InvalidAccountRecipient.selector, 1, first));
        vm.prank(C);
        p.transferFrom(A, first, 1);
        require(p.getApproved(1) == C && p.ownershipEpoch(1) == 1);
        vm.prank(C);
        p.safeTransferFrom(A, second, 1);
        vm.prank(B);
        p.setApprovalForAll(C, true);
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.InvalidAccountRecipient.selector, 2, first));
        vm.prank(C);
        p.safeTransferFrom(B, first, 2, hex"01");
        require(p.ownerOf(2) == B && p.ownershipEpoch(2) == 1 && p.balanceOf(first) == 0);
    }

    function testForeignCycle() public {
        take();
        Place other = new Place(leaf(B));
        vm.prank(B);
        other.claim(empty);
        address first = p.accountOf(1);
        address second = other.accountOf(1);
        vm.prank(A);
        p.transferFrom(A, second, 1);
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.InvalidAccountRecipient.selector, 1, first));
        vm.prank(B);
        other.safeTransferFrom(B, first, 1);
        require(other.ownerOf(1) == B && p.ownerOf(1) == second);
    }

    function sign(uint256 key, bytes32 digest) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function testAuthorityAfterResaleAndReturn() public {
        uint256 key = 12345;
        address seller = vm.addr(key);
        p = new Place(leaf(seller));
        vm.prank(seller);
        p.claim(empty);
        PlaceAccount wallet = PlaceAccount(payable(p.accountOf(1)));
        vm.deal(address(wallet), 2);
        bytes32 hash = keccak256("place");
        uint256 deadline = block.timestamp + 1 days;
        bytes memory validation = sign(key, wallet.validationDigest(hash));
        bytes memory payment = sign(key, wallet.executionDigest(C, 1, "", deadline));
        require(wallet.isValidSignature(hash, validation) == 0x1626ba7e);
        vm.prank(seller);
        p.transferFrom(seller, B, 1);
        require(p.claimantOf(1) == seller && wallet.isValidSignature(hash, validation) == 0xffffffff);
        vm.expectRevert(PlaceAccount.NotCurrentOwner.selector);
        vm.prank(seller);
        wallet.execute(C, 1, "", 0);
        vm.expectRevert(PlaceAccount.InvalidSignature.selector);
        wallet.executeWithSignature(C, 1, "", deadline, payment);
        vm.prank(B);
        p.transferFrom(B, seller, 1);
        require(wallet.nonce() == 0 && p.ownershipEpoch(1) == 3 && wallet.owner() == seller);
        require(wallet.isValidSignature(hash, validation) == 0xffffffff);
        vm.expectRevert(PlaceAccount.InvalidSignature.selector);
        wallet.executeWithSignature(C, 1, "", deadline, payment);
        payment = sign(key, wallet.executionDigest(C, 1, "", deadline));
        wallet.executeWithSignature(C, 1, "", deadline, payment);
        vm.prank(seller);
        p.transferFrom(seller, B, 1);
        vm.prank(B);
        wallet.execute(C, 1, "", 0);
        require(C.balance == 2 && wallet.nonce() == 2 && wallet.activationClaimant() == seller);
    }
}
