import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
const mocks=vi.hoisted(()=>({user:vi.fn(),org:vi.fn(),centre:vi.fn(),centres:vi.fn(),membership:vi.fn(),memberships:vi.fn(),where:vi.fn()}));
vi.mock('@/db',()=>({db:{query:{users:{findFirst:mocks.user},orgMemberships:{findFirst:mocks.org},centres:{findFirst:mocks.centre,findMany:mocks.centres},centreMemberships:{findFirst:mocks.membership,findMany:mocks.memberships}},select:()=>({from:()=>({where:mocks.where})})}}));
import {canUserAccessCentre,getUserAccessibleCentres,getUserRoleForCentre,isOrgOwner,getVisibleChildIds} from './permissions';
beforeEach(()=>{vi.resetAllMocks();mocks.user.mockResolvedValue({id:'user',organisationId:'org',role:'ORG_OWNER'});mocks.org.mockResolvedValue({role:'ORG_OWNER'});mocks.centre.mockResolvedValue({id:'centre',organisationId:'org'});mocks.centres.mockResolvedValue([{id:'centre',organisationId:'org'}]);mocks.memberships.mockResolvedValue([]);mocks.membership.mockResolvedValue(null);});
describe('live organisation entitlement in centre helpers',()=>{
 it('does not retain legacy owner access after live membership demotion',async()=>{mocks.org.mockResolvedValue({role:'TUTOR'});expect(await isOrgOwner('user')).toBe(false);expect(await canUserAccessCentre('user','centre')).toBe(false);expect(await getUserAccessibleCentres('user')).toEqual([]);expect(await getUserRoleForCentre('user','centre')).toBeNull();});
 it('denies removed membership even when stale centre assignments remain',async()=>{mocks.org.mockResolvedValue(null);mocks.membership.mockResolvedValue({role:'MANAGER',centre:{organisationId:'org'}});expect(await canUserAccessCentre('user','centre')).toBe(false);expect(await getVisibleChildIds('user','org')).toEqual([]);expect(mocks.membership).not.toHaveBeenCalled();});
 it('scopes owner role lookup to the current organisation',async()=>{mocks.centre.mockResolvedValue(null);expect(await getUserRoleForCentre('user','foreign')).toBeNull();const query=new PgDialect().sqlToQuery(mocks.centre.mock.calls[0][0].where);expect(query.params).toEqual(['foreign','org']);});
 it('denies centre memberships with missing or foreign centre relation',async()=>{mocks.org.mockResolvedValue({role:'MANAGER'});mocks.membership.mockResolvedValue({role:'MANAGER'});expect(await canUserAccessCentre('user','centre')).toBe(false);mocks.membership.mockResolvedValue({role:'MANAGER',centre:{organisationId:'other'}});expect(await getUserRoleForCentre('user','centre')).toBeNull();mocks.memberships.mockResolvedValue([{centre:{id:'foreign',organisationId:'other'}},{centre:{id:'local',organisationId:'org'}}]);expect(await getUserAccessibleCentres('user')).toEqual([{id:'local',organisationId:'org'}]);});
 it('preserves a valid assigned centre role and owner access within their tenant',async()=>{expect(await canUserAccessCentre('user','centre')).toBe(true);expect(await getVisibleChildIds('user','org')).toBeNull();expect(await getVisibleChildIds('user','other')).toEqual([]);mocks.org.mockResolvedValue({role:'FRONT_DESK'});mocks.membership.mockResolvedValue({role:'FRONT_DESK',centre:{organisationId:'org'}});expect(await getUserRoleForCentre('user','centre')).toBe('FRONT_DESK');});
 it('does not turn a database outage into an allow decision',async()=>{mocks.org.mockRejectedValue(new Error('unavailable'));await expect(canUserAccessCentre('user','centre')).rejects.toThrow('unavailable');});
});
describe('archived centres are hidden from access checks',()=>{
 it('owner queries add archived_at IS NULL',async()=>{
  await getUserAccessibleCentres('user');await canUserAccessCentre('user','centre');await getUserRoleForCentre('user','centre');
  for(const call of [mocks.centres.mock.calls[0][0],mocks.centre.mock.calls[0][0],mocks.centre.mock.calls[1][0]]){expect(new PgDialect().sqlToQuery(call.where).sql).toMatch(/"archived_at" is null/);}
 });
 it('staff lose access to an archived assigned centre',async()=>{
  mocks.org.mockResolvedValue({role:'MANAGER'});
  const archived={id:'a',organisationId:'org',archivedAt:new Date()};
  mocks.membership.mockResolvedValue({role:'MANAGER',centre:archived});
  expect(await canUserAccessCentre('user','a')).toBe(false);
  expect(await getUserRoleForCentre('user','a')).toBeNull();
  mocks.memberships.mockResolvedValue([{centre:archived},{centre:{id:'b',organisationId:'org',archivedAt:null}}]);
  expect(await getUserAccessibleCentres('user')).toEqual([{id:'b',organisationId:'org',archivedAt:null}]);
 });
});
