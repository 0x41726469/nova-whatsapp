import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { OwnerAuthService, normalizeLid, normalizePhoneNumber } from '../src/core/owner-auth.js';

describe('OwnerAuthService', () => {
  it('is fail-closed when both ownerNumbers and ownerLids are empty', () => {
    const auth = new OwnerAuthService({
      ownerNumbers: [],
      ownerLids: [],
    });

    assert.equal(auth.hasConfiguredOwners(), false);
    assert.equal(
      auth.isOwner({
        senderId: '6281234567890@s.whatsapp.net',
        senderPhoneNumber: '6281234567890',
        senderLid: '123456789012345',
      }),
      false,
    );
  });

  it('matches owner by phone number (PN) in senderPhoneNumber or senderId', () => {
    const auth = new OwnerAuthService({
      ownerNumbers: ['+62 812-3456-7890'],
      ownerLids: [],
    });

    assert.equal(auth.hasConfiguredOwners(), true);
    assert.equal(
      auth.isOwner({
        senderId: '6281234567890@s.whatsapp.net',
        senderPhoneNumber: '6281234567890',
        senderLid: null,
      }),
      true,
    );
    assert.equal(
      auth.isOwner({
        senderId: '6281234567890:2@s.whatsapp.net',
        senderPhoneNumber: null,
        senderLid: null,
      }),
      true,
    );
  });

  it('matches owner by LID in senderLid or senderId', () => {
    const auth = new OwnerAuthService({
      ownerNumbers: [],
      ownerLids: ['123456789012345@lid'],
    });

    assert.equal(auth.hasConfiguredOwners(), true);
    assert.equal(
      auth.isOwner({
        senderId: '123456789012345@lid',
        senderPhoneNumber: null,
        senderLid: '123456789012345',
      }),
      true,
    );
    assert.equal(
      auth.isOwner({
        senderId: '123456789012345:1@lid',
        senderPhoneNumber: null,
        senderLid: null,
      }),
      true,
    );
  });

  it('rejects non-owners and prevents cross-domain JID confusion', () => {
    const auth = new OwnerAuthService({
      ownerNumbers: ['6281234567890'],
      ownerLids: ['999888777666555'],
    });

    assert.equal(
      auth.isOwner({
        senderId: '6289999999999@s.whatsapp.net',
        senderPhoneNumber: '6289999999999',
        senderLid: '111222333444555',
      }),
      false,
    );

    // A LID JID with the same digits as OWNER_NUMBERS must not match as a PN
    assert.equal(normalizePhoneNumber('6281234567890@lid'), null);
    // A PN JID with the same digits as OWNER_LIDS must not match as a LID
    assert.equal(normalizeLid('999888777666555@s.whatsapp.net'), null);
  });
});
