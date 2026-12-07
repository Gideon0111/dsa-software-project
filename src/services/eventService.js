import { DomainError, ErrorCode } from "../domain/errors.js";
import { clock } from "../lib/clock.js";
import { requireText, requireInteger } from "../domain/validation.js";
import { parseRealDate } from "../domain/dates.js";
import { filterEvents, sortEvents } from "../domain/eventSearch.js";
import { paginate } from "../domain/pagination.js";
import { EventStatus } from "../domain/inventory.js";

function assertOwnsEvent(event, organizerId, action) {
  if (!organizerId || event.organizerId !== organizerId) {
    throw new DomainError(
      ErrorCode.FORBIDDEN,
      `You can only ${action} your own events`,
      { eventId: event.id },
    );
  }
}

export function createEventService(repository) {
  return {
    async createEvent({ title, city, venue, startsAt, organizerId }) {
      const t = requireText(title, "title");
      const c = requireText(city, "city");
      const v = requireText(venue, "venue");

      let startsAtIso;
      try {
        startsAtIso = new Date(parseRealDate(startsAt, "startsAt")).toISOString();
      } catch {
        throw new DomainError(ErrorCode.VALIDATION, "startsAt: is not a valid date", { field: "startsAt" });
      }

      // Events cannot be created in the past.
      if (new Date(startsAtIso).getTime() <= clock.now()) {
        throw new DomainError(ErrorCode.VALIDATION, "startsAt: must be in the future", { field: "startsAt" });
      }

      // Two events with the same title, city, venue and start time are the same event.
      const duplicate = await repository.findEventByDetails({ title: t, city: c, venue: v, startsAt: startsAtIso });
      if (duplicate) {
        throw new DomainError(
          ErrorCode.CONFLICT,
          "An event with the same title, city, venue and start time already exists",
          { field: "title" },
        );
      }

      return repository.createEvent({
        title: t,
        city: c,
        venue: v,
        startsAt: startsAtIso,
        organizerId,
      });
    },

    async addTier(eventId, { name, priceCents, capacity }, organizerId) {
      // CHANGED: fetch the event and check ownership BEFORE validating the body.
      // WHY: authorization should come first, so a non-owner gets 403 rather than
      // learning about validation rules for an event they don't own.
      const event = await repository.getEvent(eventId);
      assertOwnsEvent(event, organizerId, "add tiers to");

      const tierName = requireText(name, "name");
      const price = requireInteger(priceCents, "priceCents", { min: 0 });
      const seats = requireInteger(capacity, "capacity", { min: 1 });

      const existingTiers = await repository.listTiers(eventId);
      const clash = existingTiers.some((t) => t.name.toLowerCase() === tierName.toLowerCase());
      if (clash) {
        throw new DomainError(
          ErrorCode.CONFLICT,
          `This event already has a tier named "${tierName}"`,
          { eventId },
        );
      }

      return repository.createTier(eventId, { name: tierName, priceCents: price, capacity: seats });
    },

    async publishEvent(eventId, organizerId) {
      const event = await repository.getEvent(eventId);

      assertOwnsEvent(event, organizerId, "publish");

      if (event.status === EventStatus.PUBLISHED) {
        throw new DomainError(ErrorCode.INVALID_STATE, `Event "${eventId}" is already published`);
      }
      if (event.tierIds.length === 0) {
        throw new DomainError(ErrorCode.INVALID_STATE, `Event "${eventId}" has no ticket tiers to publish`);
      }

      return repository.updateEvent(eventId, { status: EventStatus.PUBLISHED });
    },

    async unpublishEvent(eventId, organizerId) {
      const event = await repository.getEvent(eventId);
     
      assertOwnsEvent(event, organizerId, "unpublish");

      if (event.status === EventStatus.DRAFT) {
        throw new DomainError(ErrorCode.INVALID_STATE, `Event "${eventId}" is already a draft`);
      }

      return repository.updateEvent(eventId, { status: EventStatus.DRAFT });
    },

    async getEventDetail(eventId) {
      const event = await repository.getEvent(eventId);
      if (event.status !== EventStatus.PUBLISHED) {
        throw new DomainError(ErrorCode.NOT_FOUND, `Event not found: ${eventId}`, { Event: eventId });
      }
      const tiers = await repository.listTiers(eventId);
      return {
        id: event.id,
        title: event.title,
        city: event.city,
        venue: event.venue,
        startsAt: event.startsAt,
        status: event.status,
        tiers: tiers.map((t) => ({
          id: t.id,
          eventId: t.eventId,
          name: t.name,
          priceCents: t.priceCents,
          capacity: t.capacity,
          sold: t.sold,
          available: t.capacity - t.sold,
        })),
      };
    },

    async searchEvents(criteria = {}, sortBy = "date") {
      const summaries = await repository.listEvents({
        publishedOnly: criteria.publishedOnly ?? true,
        organizerId: criteria.organizerId,
      });
      const filtered = filterEvents(summaries, criteria);
      return sortEvents(filtered, sortBy);
    },

    // Same search, but returns one page plus the numbers a pager needs. `cities` lists every
    // city that has a match for the OTHER filters, so a city dropdown covers all pages.
    async searchEventsPage(criteria = {}, sortBy = "date", pageParams = {}) {
      const summaries = await repository.listEvents({
        publishedOnly: criteria.publishedOnly ?? true,
        organizerId: criteria.organizerId,
      });
      const sorted = sortEvents(filterEvents(summaries, criteria), sortBy);
      const { items, ...pagination } = paginate(sorted, pageParams);
      const cities = [...new Set(filterEvents(summaries, { ...criteria, city: undefined }).map((e) => e.city))].sort();
      return { events: items, pagination, cities };
    },
  };
}