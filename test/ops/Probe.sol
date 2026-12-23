// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Place} from "../../src/Place.sol";

interface ProbeVm {
    function prank(address) external;
}

/// @dev Offline Forge script. Node replays the raw EVM trace as block-pinned RPC answers.
contract Probe {
    address constant MEMBER = 0x4e0fA57Bde726079356537E2F34d671E9F41ADbc;

    function run(bytes calldata args, bool useSalt, bool claim) external {
        bytes memory init = bytes.concat(type(Place).creationCode, args);
        address created;
        assembly {
            switch useSalt
            case 0 { created := create(0, add(init, 32), mload(init)) }
            default { created := create2(0, add(init, 32), mload(init), 7) }
        }
        require(created != address(0));
        Place p = Place(created);
        if (claim) {
            ProbeVm(address(uint160(uint256(keccak256("hevm cheat code"))))).prank(MEMBER);
            require(p.claimOrganisation(new bytes32[](0)) == 1531);
        }

        p.name();
        p.symbol();
        p.treasury();
        p.totalSupply();
        p.balanceOf(created);
        p.balanceOf(p.founder());
        p.individualsRoot();
        p.organisationsRoot();
        p.nextIndividualId();
        p.nextOrganisationId();
        p.claimedIndividual(MEMBER);
        p.claimedOrganisation(MEMBER);
        bytes32[] memory empty = new bytes32[](0);
        bytes32[] memory bogus = new bytes32[](1);
        bogus[0] = bytes32(type(uint256).max / 15);
        p.isIndividual(MEMBER, empty);
        p.isOrganisation(MEMBER, empty);
        p.isIndividual(MEMBER, bogus);
        p.isOrganisation(MEMBER, bogus);
        p.isIndividual(address(0xa11ce), empty);
        p.isOrganisation(address(0xa11ce), empty);

        bytes4[5] memory interfaces = [bytes4(0x01ffc9a7), 0x80ac58cd, 0x5b5e139f, 0x2a55205a, 0xffffffff];
        for (uint256 i; i < interfaces.length; i++) {
            p.supportsInterface(interfaces[i]);
        }
        for (uint256 id; id <= 3001; id++) {
            if (id == 0 || id == 3001) {
                try p.ownerOf(id) {
                    revert();
                } catch {}
            } else {
                p.ownerOf(id);
                p.claimantOf(id);
            }
        }
        uint256[7] memory prices = [uint256(0), 49, 50, 10000, 12345, 1 ether, type(uint256).max];
        for (uint256 i; i < prices.length; i++) {
            p.royaltyInfo(1, prices[i]);
            p.royaltyInfo(3000, prices[i]);
        }
        uint256[6] memory ids = [uint256(1), 60, 61, 1530, 1531, 3000];
        for (uint256 i; i < ids.length; i++) {
            p.tokenURI(ids[i]);
            p.receiptOf(ids[i]);
        }
    }
}
