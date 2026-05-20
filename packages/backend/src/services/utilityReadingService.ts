import { db } from '../database/connection';
import {
  UtilityReading,
  CreateUtilityReadingRequest,
  UpdateUtilityReadingRequest,
  UtilityReadingFilters,
  PaginatedResponse,
  PublicUser,
  Apartment,
  Booking
} from '../types';
import { createLogger } from '../utils/logger';

/**
 * Maximum value for utility meters before they roll over to 0.
 * Most utility meters are 5-6 digit displays (99999 or 999999).
 * Using 999999 as the default max meter value for safety.
 */
const DEFAULT_MAX_METER_VALUE = 999999;
const EXPORT_ROW_LIMIT = 50000;

const logger = createLogger('UtilityReadingService');

/**
 * Calculate utility usage accounting for meter rollover.
 * 
 * When a meter reaches its maximum value, it rolls over to 0.
 * This function correctly calculates usage in both normal and rollover scenarios.
 * 
 * @param startReading - The starting meter reading
 * @param endReading - The ending meter reading  
 * @param maxMeterValue - Maximum value before meter rolls over (default: 999999)
 * @returns The calculated usage (always positive or zero)
 * 
 * @example
 * // Normal case: end > start
 * calculateMeterUsage(1000, 1500) // returns 500
 * 
 * @example
 * // Rollover case: meter went from 999900 to 100
 * calculateMeterUsage(999900, 100) // returns 199 (99 to max + 100 from zero)
 */
function calculateMeterUsage(
  startReading: number | null | undefined,
  endReading: number | null | undefined,
  maxMeterValue: number = DEFAULT_MAX_METER_VALUE
): number {
  // If either reading is missing, return 0
  if (startReading === null || startReading === undefined || 
      endReading === null || endReading === undefined) {
    return 0;
  }

  // Normal case: end reading is greater than or equal to start reading
  if (endReading >= startReading) {
    return endReading - startReading;
  }

  // Rollover case: meter rolled over from max to 0
  // Usage = (maxMeterValue - startReading) + endReading
  // Example: start=999900, end=100, max=999999
  // Usage = (999999 - 999900) + 100 = 99 + 100 = 199
  return (maxMeterValue - startReading) + endReading;
}

export class UtilityReadingService {
  
  /**
   * Get all utility readings with filtering, sorting, and pagination
   */
  async getUtilityReadings(filters: UtilityReadingFilters = {}, villageFilter?: number): Promise<PaginatedResponse<UtilityReading & { 
    apartment?: Apartment; 
    booking?: Booking;
    created_by_user?: PublicUser;
    water_cost?: number;
    electricity_cost?: number;
    total_cost?: number;
  }>> {
    const {
      apartment_id,
      booking_id,
      village_id,
      who_pays,
      start_date_from,
      start_date_to,
      end_date_from,
      end_date_to,
      has_water_readings,
      has_electricity_readings,
      created_by,
      search,
      page = 1,
      limit = 10,
      sort_by = 'start_date',
      sort_order = 'desc'
    } = filters;

    // Validate pagination parameters
    const validatedPage = Math.max(1, page);
    const validatedLimit = Math.min(Math.max(1, limit), 100);

    let query = db('utility_readings as ur')
      .leftJoin('apartments as a', 'ur.apartment_id', 'a.id')
      .leftJoin('villages as v', 'a.village_id', 'v.id')
      .leftJoin('bookings as b', 'ur.booking_id', 'b.id')
      .leftJoin('users as creator', 'ur.created_by', 'creator.id')
      .leftJoin('users as owner', 'a.owner_id', 'owner.id')
      .leftJoin('users as booking_user', 'b.user_id', 'booking_user.id')
      .select(
        'ur.*',
        // Apartment details
        'a.name as apartment_name',
        'a.village_id as apartment_village_id',
        'a.phase as apartment_phase',
        'a.owner_id as apartment_owner_id',
        // Update: use paying_status_id and sales_status_id for new status types
        'a.paying_status_id as apartment_paying_status_id',
        'a.sales_status_id as apartment_sales_status_id',
        'a.created_by as apartment_created_by',
        'a.created_at as apartment_created_at',
        'a.updated_at as apartment_updated_at',
        // Village details
        'v.name as village_name',
        'v.electricity_price as village_electricity_price',
        'v.water_price as village_water_price',
        'v.phases as village_phases',
        'v.created_at as village_created_at',
        'v.updated_at as village_updated_at',
        // Apartment owner details
        'owner.name as owner_name',
        'owner.email as owner_email',
        'owner.phone_number as owner_phone',
        'owner.role as owner_role',
        'owner.is_active as owner_is_active',
        'owner.created_at as owner_created_at',
        'owner.updated_at as owner_updated_at',
        // Booking details (if exists)
        'b.user_id as booking_user_id',
        'b.user_type as booking_user_type',
        'b.number_of_people as booking_number_of_people',
        'b.arrival_date as booking_arrival_date',
        'b.leaving_date as booking_leaving_date',
        'b.status as booking_status',
        'b.notes as booking_notes',
        'b.created_by as booking_created_by',
        'b.created_at as booking_created_at',
        'b.updated_at as booking_updated_at',
        // Booking user details
        'booking_user.name as booking_user_name',
        'booking_user.email as booking_user_email',
        'booking_user.phone_number as booking_user_phone',
        'booking_user.role as booking_user_role',
        'booking_user.is_active as booking_user_is_active',
        // Creator details
        'creator.name as creator_name',
        'creator.email as creator_email',
        'creator.phone_number as creator_phone',
        'creator.role as creator_role',
        'creator.is_active as creator_is_active',
        'creator.created_at as creator_created_at',
        'creator.updated_at as creator_updated_at'
      );

    // Apply filters
    if (apartment_id) {
      query = query.where('ur.apartment_id', apartment_id);
    }

    if (booking_id) {
      query = query.where('ur.booking_id', booking_id);
    }

    if (village_id) {
      query = query.where('a.village_id', village_id);
    }

    if (who_pays) {
      query = query.where('ur.who_pays', who_pays);
    }

    if (created_by) {
      query = query.where('ur.created_by', created_by);
    }

    if (start_date_from) {
      query = query.where('ur.start_date', '>=', new Date(start_date_from));
    }

    if (start_date_to) {
      query = query.where('ur.start_date', '<=', new Date(start_date_to));
    }

    if (end_date_from) {
      query = query.where('ur.end_date', '>=', new Date(end_date_from));
    }

    if (end_date_to) {
      query = query.where('ur.end_date', '<=', new Date(end_date_to));
    }

    if (has_water_readings !== undefined) {
      if (has_water_readings) {
        query = query.whereNotNull('ur.water_start_reading').whereNotNull('ur.water_end_reading');
      } else {
        query = query.where(function() {
          this.whereNull('ur.water_start_reading').orWhereNull('ur.water_end_reading');
        });
      }
    }

    if (has_electricity_readings !== undefined) {
      if (has_electricity_readings) {
        query = query.whereNotNull('ur.electricity_start_reading').whereNotNull('ur.electricity_end_reading');
      } else {
        query = query.where(function() {
          this.whereNull('ur.electricity_start_reading').orWhereNull('ur.electricity_end_reading');
        });
      }
    }

    if (search && search.trim()) {
      const searchTerm = search.trim();
      query = query.where(function() {
        this.where('a.name', 'ilike', `%${searchTerm}%`)
            .orWhere('v.name', 'ilike', `%${searchTerm}%`)
            .orWhere('owner.name', 'ilike', `%${searchTerm}%`)
            .orWhere('booking_user.name', 'ilike', `%${searchTerm}%`);
      });
    }

    // Apply village filter if provided (for admin users with responsible_village)
    if (villageFilter) {
      query = query.where('a.village_id', villageFilter);
    }

    // Get total count for pagination
    const countQuery = db('utility_readings as ur')
      .leftJoin('apartments as a', 'ur.apartment_id', 'a.id')
      .leftJoin('villages as v', 'a.village_id', 'v.id')
      .leftJoin('users as owner', 'a.owner_id', 'owner.id')
      .leftJoin('bookings as b', 'ur.booking_id', 'b.id')
      .leftJoin('users as booking_user', 'b.user_id', 'booking_user.id');

    // Apply the same filters to count query
    if (apartment_id) countQuery.where('ur.apartment_id', apartment_id);
    if (booking_id) countQuery.where('ur.booking_id', booking_id);
    if (village_id) countQuery.where('a.village_id', village_id);
    if (who_pays) countQuery.where('ur.who_pays', who_pays);
    if (created_by) countQuery.where('ur.created_by', created_by);
    if (start_date_from) countQuery.where('ur.start_date', '>=', new Date(start_date_from));
    if (start_date_to) countQuery.where('ur.start_date', '<=', new Date(start_date_to));
    if (end_date_from) countQuery.where('ur.end_date', '>=', new Date(end_date_from));
    if (end_date_to) countQuery.where('ur.end_date', '<=', new Date(end_date_to));
    
    if (has_water_readings !== undefined) {
      if (has_water_readings) {
        countQuery.whereNotNull('ur.water_start_reading').whereNotNull('ur.water_end_reading');
      } else {
        countQuery.where(function() {
          this.whereNull('ur.water_start_reading').orWhereNull('ur.water_end_reading');
        });
      }
    }

    if (has_electricity_readings !== undefined) {
      if (has_electricity_readings) {
        countQuery.whereNotNull('ur.electricity_start_reading').whereNotNull('ur.electricity_end_reading');
      } else {
        countQuery.where(function() {
          this.whereNull('ur.electricity_start_reading').orWhereNull('ur.electricity_end_reading');
        });
      }
    }
    
    if (search && search.trim()) {
      const searchTerm = search.trim();
      countQuery.where(function() {
        this.where('a.name', 'ilike', `%${searchTerm}%`)
            .orWhere('v.name', 'ilike', `%${searchTerm}%`)
            .orWhere('owner.name', 'ilike', `%${searchTerm}%`)
            .orWhere('booking_user.name', 'ilike', `%${searchTerm}%`);
      });
    }

    // Apply village filter to count query if provided
    if (villageFilter) {
      countQuery.where('a.village_id', villageFilter);
    }

    const [{ count }] = await countQuery.count('ur.id as count');
    const total = parseInt(count as string);

    // Apply sorting
    const validSortFields = ['start_date', 'end_date', 'apartment_name', 'village_name', 'who_pays', 'created_at'];
    const sortField = validSortFields.includes(sort_by) ? sort_by : 'start_date';
    const validSortOrder = sort_order === 'desc' ? 'desc' : 'asc';
    
    if (sortField === 'apartment_name') {
      query = query.orderBy('a.name', validSortOrder);
    } else if (sortField === 'village_name') {
      query = query.orderBy('v.name', validSortOrder);
    } else {
      query = query.orderBy(`ur.${sortField}`, validSortOrder);
    }

    // Apply pagination
    const offset = (validatedPage - 1) * validatedLimit;
    query = query.limit(validatedLimit).offset(offset);

    const utilityReadings = await query;

    // Transform data and calculate costs
    const transformedUtilityReadings = utilityReadings.map((ur: any) => {
      // Prefer stored snapshot costs; fall back to live rate for legacy null rows
      const waterCost = (ur.water_cost !== null && ur.water_cost !== undefined)
        ? parseFloat(ur.water_cost)
        : calculateMeterUsage(
            ur.water_start_reading ? parseFloat(ur.water_start_reading) : null,
            ur.water_end_reading ? parseFloat(ur.water_end_reading) : null
          ) * (parseFloat(ur.village_water_price) || 0);
      const electricityCost = (ur.electricity_cost !== null && ur.electricity_cost !== undefined)
        ? parseFloat(ur.electricity_cost)
        : calculateMeterUsage(
            ur.electricity_start_reading ? parseFloat(ur.electricity_start_reading) : null,
            ur.electricity_end_reading ? parseFloat(ur.electricity_end_reading) : null
          ) * (parseFloat(ur.village_electricity_price) || 0);
      const totalCost = waterCost + electricityCost;

      return {
        id: ur.id,
        booking_id: ur.booking_id || undefined,
        apartment_id: ur.apartment_id,
        water_start_reading: ur.water_start_reading ? parseFloat(ur.water_start_reading) : undefined,
        water_end_reading: ur.water_end_reading ? parseFloat(ur.water_end_reading) : undefined,
        electricity_start_reading: ur.electricity_start_reading ? parseFloat(ur.electricity_start_reading) : undefined,
        electricity_end_reading: ur.electricity_end_reading ? parseFloat(ur.electricity_end_reading) : undefined,
        start_date: new Date(ur.start_date),
        end_date: new Date(ur.end_date),
        who_pays: ur.who_pays,
        created_by: ur.created_by,
        created_at: new Date(ur.created_at),
        updated_at: new Date(ur.updated_at),
        water_cost: waterCost,
        electricity_cost: electricityCost,
        total_cost: totalCost,
        apartment: {
          id: ur.apartment_id,
          name: ur.apartment_name,
          village_id: ur.apartment_village_id,
          phase: ur.apartment_phase,
          owner_id: ur.apartment_owner_id,
          // Update: use new status fields for compatibility
          paying_status: 'transfer' as 'transfer' | 'rent' | 'non-payer' | undefined, // Backward compatibility default
          paying_status_id: ur.apartment_paying_status_id || 1,
          sales_status_id: ur.apartment_sales_status_id || 1,
          sales_status: 'not for sale' as 'for sale' | 'not for sale',
          created_by: ur.apartment_created_by,
          created_at: new Date(ur.apartment_created_at),
          updated_at: new Date(ur.apartment_updated_at),
          village: {
            id: ur.apartment_village_id,
            name: ur.village_name,
            electricity_price: parseFloat(ur.village_electricity_price),
            water_price: parseFloat(ur.village_water_price),
            phases: ur.village_phases,
            created_at: new Date(ur.village_created_at),
            updated_at: new Date(ur.village_updated_at)
          },
          owner: ur.owner_name ? {
            id: ur.apartment_owner_id,
            name: ur.owner_name,
            email: ur.owner_email,
            phone_number: ur.owner_phone || undefined,
            role: ur.owner_role,
            is_active: Boolean(ur.owner_is_active),
            created_at: new Date(ur.owner_created_at),
            updated_at: new Date(ur.owner_updated_at)
          } : undefined
        },
        booking: ur.booking_arrival_date ? {
          id: ur.booking_id,
          apartment_id: ur.apartment_id,
          user_id: ur.booking_user_id,
          user_type: ur.booking_user_type,
          number_of_people: ur.booking_number_of_people || 0,
          arrival_date: new Date(ur.booking_arrival_date),
          leaving_date: new Date(ur.booking_leaving_date),
          status: ur.booking_status,
          notes: ur.booking_notes || undefined,
          created_by: ur.booking_created_by,
          created_at: new Date(ur.booking_created_at),
          updated_at: new Date(ur.booking_updated_at),
          user: ur.booking_user_name ? {
            id: ur.booking_user_id,
            name: ur.booking_user_name,
            email: ur.booking_user_email,
            phone_number: ur.booking_user_phone || undefined,
            role: ur.booking_user_role,
            is_active: Boolean(ur.booking_user_is_active),
            created_at: new Date(),
            updated_at: new Date()
          } : undefined
        } : undefined,
        created_by_user: ur.creator_name ? {
          id: ur.created_by,
          name: ur.creator_name,
          email: ur.creator_email,
          phone_number: ur.creator_phone || undefined,
          role: ur.creator_role,
          is_active: Boolean(ur.creator_is_active),
          created_at: ur.creator_created_at ? new Date(ur.creator_created_at) : new Date(0),
          updated_at: ur.creator_updated_at ? new Date(ur.creator_updated_at) : new Date(0)
        } : undefined
      };
    });

    return {
      data: transformedUtilityReadings,
      pagination: {
        page: validatedPage,
        limit: validatedLimit,
        total,
        total_pages: Math.ceil(total / validatedLimit)
      }
    };
  }

  /**
   * Export utility readings (all filtered, no pagination)
   */
  async exportUtilityReadings(filters: UtilityReadingFilters = {}, villageFilter?: number) {
    const {
      apartment_id,
      booking_id,
      village_id,
      who_pays,
      start_date_from,
      start_date_to,
      end_date_from,
      end_date_to,
      has_water_readings,
      has_electricity_readings,
      created_by,
      search,
      sort_by = 'start_date',
      sort_order = 'desc'
    } = filters;

    let query = db('utility_readings as ur')
      .leftJoin('apartments as a', 'ur.apartment_id', 'a.id')
      .leftJoin('villages as v', 'a.village_id', 'v.id')
      .leftJoin('bookings as b', 'ur.booking_id', 'b.id')
      .leftJoin('users as creator', 'ur.created_by', 'creator.id')
      .leftJoin('users as booking_user', 'b.user_id', 'booking_user.id')
      .select(
        'ur.*',
        'a.name as apartment_name',
        'v.name as village_name',
        'b.id as booking_id',
        'booking_user.name as booking_user_name',
        'creator.name as creator_name'
      );

    if (apartment_id) query = query.where('ur.apartment_id', apartment_id);
    if (booking_id) query = query.where('ur.booking_id', booking_id);
    if (village_id) query = query.where('a.village_id', village_id);
    if (who_pays) query = query.where('ur.who_pays', who_pays);
    if (created_by) query = query.where('ur.created_by', created_by);
    if (start_date_from) query = query.where('ur.start_date', '>=', new Date(start_date_from));
    if (start_date_to) query = query.where('ur.start_date', '<=', new Date(start_date_to));
    if (end_date_from) query = query.where('ur.end_date', '>=', new Date(end_date_from));
    if (end_date_to) query = query.where('ur.end_date', '<=', new Date(end_date_to));

    if (has_water_readings !== undefined) {
      if (has_water_readings) {
        query = query.whereNotNull('ur.water_start_reading').whereNotNull('ur.water_end_reading');
      } else {
        query = query.where(function() {
          this.whereNull('ur.water_start_reading').orWhereNull('ur.water_end_reading');
        });
      }
    }

    if (has_electricity_readings !== undefined) {
      if (has_electricity_readings) {
        query = query.whereNotNull('ur.electricity_start_reading').whereNotNull('ur.electricity_end_reading');
      } else {
        query = query.where(function() {
          this.whereNull('ur.electricity_start_reading').orWhereNull('ur.electricity_end_reading');
        });
      }
    }

    if (search && search.trim()) {
      const searchTerm = search.trim();
      query = query.where(function() {
        this.where('a.name', 'ilike', `%${searchTerm}%`)
            .orWhere('v.name', 'ilike', `%${searchTerm}%`)
            .orWhere('creator.name', 'ilike', `%${searchTerm}%`)
            .orWhere('booking_user.name', 'ilike', `%${searchTerm}%`);
      });
    }

    if (villageFilter) {
      query = query.where('a.village_id', villageFilter);
    }

    const countQuery = query.clone().clearSelect().clearOrder().count('ur.id as total');
    const [{ total }] = await countQuery;
    const totalCount = parseInt(total as string);
    if (totalCount > EXPORT_ROW_LIMIT) {
      const error: any = new Error(`Export limit of ${EXPORT_ROW_LIMIT} rows exceeded. Narrow your filters and try again.`);
      error.code = 'EXPORT_LIMIT_EXCEEDED';
      throw error;
    }

    const validSortFields = ['start_date', 'end_date', 'apartment_name', 'village_name', 'who_pays', 'created_at'];
    const sortField = validSortFields.includes(sort_by) ? sort_by : 'start_date';
    const validSortOrder = sort_order === 'desc' ? 'desc' : 'asc';

    if (sortField === 'apartment_name') {
      query = query.orderBy('a.name', validSortOrder);
    } else if (sortField === 'village_name') {
      query = query.orderBy('v.name', validSortOrder);
    } else {
      query = query.orderBy(`ur.${sortField}`, validSortOrder);
    }

    const rows = await query;

    return rows.map((ur: any) => ({
      id: ur.id,
      apartment: ur.apartment_name || 'Unknown',
      village: ur.village_name || 'Unknown',
      water_start_reading: ur.water_start_reading ?? '',
      water_end_reading: ur.water_end_reading ?? '',
      electricity_start_reading: ur.electricity_start_reading ?? '',
      electricity_end_reading: ur.electricity_end_reading ?? '',
      start_date: ur.start_date,
      end_date: ur.end_date,
      who_pays: ur.who_pays,
      booking_user: ur.booking_user_name || 'No booking',
      created_by: ur.creator_name || 'Unknown'
    }));
  }

  /**
   * Get utility reading by ID
   */
  async getUtilityReadingById(id: number): Promise<(UtilityReading & { 
    apartment?: Apartment; 
    booking?: Booking;
    created_by_user?: PublicUser;
    water_cost?: number;
    electricity_cost?: number;
    total_cost?: number;
  }) | null> {
    if (!id || id <= 0) {
      return null;
    }

    const utilityReading = await db('utility_readings as ur')
      .leftJoin('apartments as a', 'ur.apartment_id', 'a.id')
      .leftJoin('villages as v', 'a.village_id', 'v.id')
      .leftJoin('bookings as b', 'ur.booking_id', 'b.id')
      .leftJoin('users as creator', 'ur.created_by', 'creator.id')
      .leftJoin('users as owner', 'a.owner_id', 'owner.id')
      .leftJoin('users as booking_user', 'b.user_id', 'booking_user.id')
      .select(
        'ur.*',
        // Apartment details
        'a.name as apartment_name',
        'a.village_id as apartment_village_id',
        'a.phase as apartment_phase',
        'a.owner_id as apartment_owner_id',
        // Update: use paying_status_id and sales_status_id for new status types
        'a.paying_status_id as apartment_paying_status_id',
        'a.sales_status_id as apartment_sales_status_id',
        'a.created_by as apartment_created_by',
        'a.created_at as apartment_created_at',
        'a.updated_at as apartment_updated_at',
        // Village details
        'v.name as village_name',
        'v.electricity_price as village_electricity_price',
        'v.water_price as village_water_price',
        'v.phases as village_phases',
        'v.created_at as village_created_at',
        'v.updated_at as village_updated_at',
        // Apartment owner details
        'owner.name as owner_name',
        'owner.email as owner_email',
        'owner.phone_number as owner_phone',
        'owner.role as owner_role',
        'owner.is_active as owner_is_active',
        'owner.created_at as owner_created_at',
        'owner.updated_at as owner_updated_at',
        // Booking details (if exists)
        'b.user_id as booking_user_id',
        'b.user_type as booking_user_type',
        'b.number_of_people as booking_number_of_people',
        'b.arrival_date as booking_arrival_date',
        'b.leaving_date as booking_leaving_date',
        'b.status as booking_status',
        'b.notes as booking_notes',
        'b.created_by as booking_created_by',
        'b.created_at as booking_created_at',
        'b.updated_at as booking_updated_at',
        // Booking user details
        'booking_user.name as booking_user_name',
        'booking_user.email as booking_user_email',
        'booking_user.phone_number as booking_user_phone',
        'booking_user.role as booking_user_role',
        'booking_user.is_active as booking_user_is_active',
        // Creator details
        'creator.name as creator_name',
        'creator.email as creator_email',
        'creator.phone_number as creator_phone',
        'creator.role as creator_role',
        'creator.is_active as creator_is_active',
        'creator.created_at as creator_created_at',
        'creator.updated_at as creator_updated_at'
      )
      .where('ur.id', id)
      .first();

    if (!utilityReading) {
      return null;
    }

    // Prefer stored snapshot costs; fall back to live rate for legacy null rows
    const waterCost = (utilityReading.water_cost !== null && utilityReading.water_cost !== undefined)
      ? parseFloat(utilityReading.water_cost)
      : calculateMeterUsage(
          utilityReading.water_start_reading ? parseFloat(utilityReading.water_start_reading) : null,
          utilityReading.water_end_reading ? parseFloat(utilityReading.water_end_reading) : null
        ) * (parseFloat(utilityReading.village_water_price) || 0);
    const electricityCost = (utilityReading.electricity_cost !== null && utilityReading.electricity_cost !== undefined)
      ? parseFloat(utilityReading.electricity_cost)
      : calculateMeterUsage(
          utilityReading.electricity_start_reading ? parseFloat(utilityReading.electricity_start_reading) : null,
          utilityReading.electricity_end_reading ? parseFloat(utilityReading.electricity_end_reading) : null
        ) * (parseFloat(utilityReading.village_electricity_price) || 0);
    const totalCost = waterCost + electricityCost;

    return {
      id: utilityReading.id,
      booking_id: utilityReading.booking_id || undefined,
      apartment_id: utilityReading.apartment_id,
      water_start_reading: utilityReading.water_start_reading ? parseFloat(utilityReading.water_start_reading) : undefined,
      water_end_reading: utilityReading.water_end_reading ? parseFloat(utilityReading.water_end_reading) : undefined,
      electricity_start_reading: utilityReading.electricity_start_reading ? parseFloat(utilityReading.electricity_start_reading) : undefined,
      electricity_end_reading: utilityReading.electricity_end_reading ? parseFloat(utilityReading.electricity_end_reading) : undefined,
      start_date: new Date(utilityReading.start_date),
      end_date: new Date(utilityReading.end_date),
      who_pays: utilityReading.who_pays,
      created_by: utilityReading.created_by,
      created_at: new Date(utilityReading.created_at),
      updated_at: new Date(utilityReading.updated_at),
      water_cost: waterCost,
      electricity_cost: electricityCost,
      total_cost: totalCost,
      apartment: {
        id: utilityReading.apartment_id,
        name: utilityReading.apartment_name,
        village_id: utilityReading.apartment_village_id,
        phase: utilityReading.apartment_phase,
        owner_id: utilityReading.apartment_owner_id,
        // Update: use new status fields for compatibility
        paying_status: 'transfer' as 'transfer' | 'rent' | 'non-payer' | undefined, // Backward compatibility default
        paying_status_id: utilityReading.apartment_paying_status_id || 1,
        sales_status_id: utilityReading.apartment_sales_status_id || 1,
        sales_status: 'not for sale' as 'for sale' | 'not for sale',
            created_by: utilityReading.apartment_created_by,
            created_at: new Date(utilityReading.apartment_created_at),
        updated_at: new Date(utilityReading.apartment_updated_at),
        village: {
          id: utilityReading.apartment_village_id,
          name: utilityReading.village_name,
          electricity_price: parseFloat(utilityReading.village_electricity_price),
          water_price: parseFloat(utilityReading.village_water_price),
          phases: utilityReading.village_phases,
          created_at: new Date(utilityReading.village_created_at),
          updated_at: new Date(utilityReading.village_updated_at)
        },
        owner: utilityReading.owner_name ? {
          id: utilityReading.apartment_owner_id,
          name: utilityReading.owner_name,
          email: utilityReading.owner_email,
          phone_number: utilityReading.owner_phone || undefined,
          role: utilityReading.owner_role,
          is_active: Boolean(utilityReading.owner_is_active),
          created_at: new Date(utilityReading.owner_created_at),
          updated_at: new Date(utilityReading.owner_updated_at)
        } : undefined
          },
          booking: utilityReading.booking_arrival_date ? {
            id: utilityReading.booking_id,
            apartment_id: utilityReading.apartment_id,
            user_id: utilityReading.booking_user_id,
            user_type: utilityReading.booking_user_type,
            number_of_people: utilityReading.booking_number_of_people || 0,
            arrival_date: new Date(utilityReading.booking_arrival_date),
            leaving_date: new Date(utilityReading.booking_leaving_date),
            status: utilityReading.booking_status,
            notes: utilityReading.booking_notes || undefined,
            created_by: utilityReading.booking_created_by,
            created_at: new Date(utilityReading.booking_created_at),
            updated_at: new Date(utilityReading.booking_updated_at),
            user: utilityReading.booking_user_name ? {
              id: utilityReading.booking_user_id,
              name: utilityReading.booking_user_name,
              email: utilityReading.booking_user_email,
              phone_number: utilityReading.booking_user_phone || undefined,
              role: utilityReading.booking_user_role,
              is_active: Boolean(utilityReading.booking_user_is_active),
              created_at: new Date(),
              updated_at: new Date()
            } : undefined
          } : undefined,
          created_by_user: utilityReading.creator_name ? {
            id: utilityReading.created_by,
            name: utilityReading.creator_name,
            email: utilityReading.creator_email,
            phone_number: utilityReading.creator_phone || undefined,
            role: utilityReading.creator_role,
            is_active: Boolean(utilityReading.creator_is_active),
            created_at: utilityReading.creator_created_at ? new Date(utilityReading.creator_created_at) : new Date(0),
            updated_at: utilityReading.creator_updated_at ? new Date(utilityReading.creator_updated_at) : new Date(0)
          } : undefined
      };
  }

  /**
   * Create a new utility reading
   * 
   * This operation is wrapped in a database transaction to ensure atomicity.
   * All validations and the insert happen within the same transaction.
   */
  async createUtilityReading(data: CreateUtilityReadingRequest, createdBy: number): Promise<UtilityReading> {
    // Input validation (outside transaction for fast fail)
    if (!data.apartment_id || data.apartment_id <= 0) {
      throw new Error('Valid apartment ID is required');
    }

    if (!data.start_date || !data.end_date) {
      throw new Error('Start date and end date are required');
    }

    const startDate = new Date(data.start_date);
    const endDate = new Date(data.end_date);

    if (startDate >= endDate) {
      throw new Error('End date must be after start date');
    }

    if (!['owner', 'renter', 'company'].includes(data.who_pays)) {
      throw new Error('who_pays must be owner, renter, or company');
    }

    // Validate reading pairs: if one is provided, both must be provided
    const hasWaterStart = data.water_start_reading !== undefined && data.water_start_reading !== null;
    const hasWaterEnd = data.water_end_reading !== undefined && data.water_end_reading !== null;
    const hasElecStart = data.electricity_start_reading !== undefined && data.electricity_start_reading !== null;
    const hasElecEnd = data.electricity_end_reading !== undefined && data.electricity_end_reading !== null;

    if ((hasWaterStart && !hasWaterEnd) || (!hasWaterStart && hasWaterEnd)) {
      throw new Error('Water readings must be provided as a pair (both start and end, or neither)');
    }

    if ((hasElecStart && !hasElecEnd) || (!hasElecStart && hasElecEnd)) {
      throw new Error('Electricity readings must be provided as a pair (both start and end, or neither)');
    }

    // Use transaction for atomicity
    const createdId = await db.transaction(async (trx) => {
      // Validate apartment exists (with row lock for consistency)
      const apartment = await trx('apartments')
        .where('id', data.apartment_id)
        .forUpdate()
        .first();
      if (!apartment) {
        throw new Error('Apartment not found');
      }

      // Validate booking if provided
      if (data.booking_id) {
        const booking = await trx('bookings').where('id', data.booking_id).first();
        if (!booking) {
          throw new Error('Booking not found');
        }
        
        if (booking.apartment_id !== data.apartment_id) {
          throw new Error('Booking must belong to the specified apartment');
        }
      }

      // Fetch village rates to snapshot costs at creation time
      const village = await trx('villages').where('id', apartment.village_id).first();
      const waterPrice = village ? parseFloat(village.water_price) || 0 : 0;
      const electricityPrice = village ? parseFloat(village.electricity_price) || 0 : 0;
      const snapshotWaterCost = calculateMeterUsage(data.water_start_reading ?? null, data.water_end_reading ?? null) * waterPrice;
      const snapshotElectricityCost = calculateMeterUsage(data.electricity_start_reading ?? null, data.electricity_end_reading ?? null) * electricityPrice;

      try {
        const [utilityReadingId] = await trx('utility_readings')
          .insert({
            apartment_id: data.apartment_id,
            booking_id: data.booking_id || null,
            water_start_reading: data.water_start_reading ?? null,
            water_end_reading: data.water_end_reading ?? null,
            electricity_start_reading: data.electricity_start_reading ?? null,
            electricity_end_reading: data.electricity_end_reading ?? null,
            start_date: startDate,
            end_date: endDate,
            who_pays: data.who_pays,
            created_by: createdBy,
            created_at: new Date(),
            updated_at: new Date(),
            water_cost: snapshotWaterCost,
            electricity_cost: snapshotElectricityCost
          })
          .returning('id');

        const id = typeof utilityReadingId === 'object' ? utilityReadingId.id : utilityReadingId;
        return id;
      } catch (error: any) {
        if (error.code === '23503' || error.message?.includes('foreign key')) {
          throw new Error('Invalid reference to apartment or booking');
        }
        if (error.code === '23514' || error.message?.includes('check constraint')) {
          throw new Error('Data validation failed: ensure dates are in correct order');
        }
        throw new Error(`Failed to create utility reading: ${error.message}`);
      }
    });

    // Fetch the created record after the transaction commits to avoid visibility issues
    const utilityReading = await this.getUtilityReadingById(createdId);
    if (!utilityReading) {
      throw new Error('Failed to create utility reading');
    }

    return utilityReading;
  }

  /**
   * Update a utility reading
   * 
   * This operation is wrapped in a database transaction to ensure atomicity.
   */
  async updateUtilityReading(id: number, data: UpdateUtilityReadingRequest): Promise<UtilityReading> {
    if (!id || id <= 0) {
      throw new Error('Invalid utility reading ID');
    }

    // Check if utility reading exists (outside transaction for fast fail)
    const existingReading = await this.getUtilityReadingById(id);
    if (!existingReading) {
      throw new Error('Utility reading not found');
    }

    // Validate dates if provided
    if (data.start_date && data.end_date) {
      const startDate = new Date(data.start_date);
      const endDate = new Date(data.end_date);
      
      if (startDate >= endDate) {
        throw new Error('End date must be after start date');
      }
    }

    // Validate who_pays if provided
    if (data.who_pays && !['owner', 'renter', 'company'].includes(data.who_pays)) {
      throw new Error('who_pays must be owner, renter, or company');
    }

    // Use transaction for atomicity
    await db.transaction(async (trx) => {
      // Validate apartment if provided
      if (data.apartment_id) {
        const apartment = await trx('apartments').where('id', data.apartment_id).first();
        if (!apartment) {
          throw new Error('Apartment not found');
        }
      }

      // Validate booking if provided
      if (data.booking_id) {
        const booking = await trx('bookings').where('id', data.booking_id).first();
        if (!booking) {
          throw new Error('Booking not found');
        }

        const apartmentId = data.apartment_id || existingReading.apartment_id;
        if (booking.apartment_id !== apartmentId) {
          throw new Error('Booking must belong to the specified apartment');
        }
      }

      try {
        // Prepare update data
        const updateData: any = { updated_at: new Date() };

        if (data.apartment_id !== undefined) updateData.apartment_id = data.apartment_id;
        if (data.booking_id !== undefined) updateData.booking_id = data.booking_id;
        if (data.water_start_reading !== undefined) updateData.water_start_reading = data.water_start_reading;
        if (data.water_end_reading !== undefined) updateData.water_end_reading = data.water_end_reading;
        if (data.electricity_start_reading !== undefined) updateData.electricity_start_reading = data.electricity_start_reading;
        if (data.electricity_end_reading !== undefined) updateData.electricity_end_reading = data.electricity_end_reading;
        if (data.start_date !== undefined) updateData.start_date = new Date(data.start_date);
        if (data.end_date !== undefined) updateData.end_date = new Date(data.end_date);
        if (data.who_pays !== undefined) updateData.who_pays = data.who_pays;

        // Recompute and snapshot costs whenever any reading or apartment changes
        const readingsChanged =
          data.water_start_reading !== undefined ||
          data.water_end_reading !== undefined ||
          data.electricity_start_reading !== undefined ||
          data.electricity_end_reading !== undefined ||
          data.apartment_id !== undefined;

        if (readingsChanged) {
          const effectiveApartmentId = data.apartment_id ?? existingReading.apartment_id;
          const effectiveWaterStart = data.water_start_reading !== undefined ? data.water_start_reading : (existingReading.water_start_reading ?? null);
          const effectiveWaterEnd = data.water_end_reading !== undefined ? data.water_end_reading : (existingReading.water_end_reading ?? null);
          const effectiveElecStart = data.electricity_start_reading !== undefined ? data.electricity_start_reading : (existingReading.electricity_start_reading ?? null);
          const effectiveElecEnd = data.electricity_end_reading !== undefined ? data.electricity_end_reading : (existingReading.electricity_end_reading ?? null);

          const apt = await trx('apartments').where('id', effectiveApartmentId).first();
          const vil = apt ? await trx('villages').where('id', apt.village_id).first() : null;
          const waterPrice = vil ? parseFloat(vil.water_price) || 0 : 0;
          const electricityPrice = vil ? parseFloat(vil.electricity_price) || 0 : 0;

          updateData.water_cost = calculateMeterUsage(effectiveWaterStart, effectiveWaterEnd) * waterPrice;
          updateData.electricity_cost = calculateMeterUsage(effectiveElecStart, effectiveElecEnd) * electricityPrice;
        }

        await trx('utility_readings').where('id', id).update(updateData);
      } catch (error: any) {
        if (error.code === '23503' || error.message?.includes('foreign key')) {
          throw new Error('Invalid reference to apartment or booking');
        }
        if (error.code === '23514' || error.message?.includes('check constraint')) {
          throw new Error('Data validation failed: ensure dates are in correct order');
        }
        throw new Error(`Failed to update utility reading: ${error.message}`);
      }
    });

    const updatedReading = await this.getUtilityReadingById(id);
    if (!updatedReading) {
      throw new Error('Failed to update utility reading');
    }

    return updatedReading;
  }

  /**
   * Delete a utility reading
   */
  async deleteUtilityReading(id: number): Promise<void> {
    if (!id || id <= 0) {
      throw new Error('Invalid utility reading ID');
    }

    // Check if utility reading exists
    const utilityReading = await this.getUtilityReadingById(id);
    if (!utilityReading) {
      throw new Error('Utility reading not found');
    }

    try {
      await db('utility_readings').where('id', id).del();
    } catch (error: any) {
      throw new Error(`Failed to delete utility reading: ${error.message}`);
    }
  }

  /**
   * Get utility reading statistics
   */
  async getUtilityReadingStats(): Promise<{
    total_readings: number;
    by_who_pays: { who_pays: string; count: number; avg_cost: number }[];
    by_village: { village_name: string; reading_count: number; avg_cost: number }[];
    recent_readings: number;
  }> {
    // Total utility readings
    const [{ count: totalReadings }] = await db('utility_readings').count('id as count');

    // By who_pays with average cost
    const byWhoPays = await db('utility_readings as ur')
      .leftJoin('apartments as a', 'ur.apartment_id', 'a.id')
      .leftJoin('villages as v', 'a.village_id', 'v.id')
      .select('ur.who_pays')
      .count('ur.id as count')
      .avg(db.raw(`
        CASE 
          WHEN ur.water_start_reading IS NOT NULL AND ur.water_end_reading IS NOT NULL 
            AND ur.electricity_start_reading IS NOT NULL AND ur.electricity_end_reading IS NOT NULL
          THEN (ur.water_end_reading - ur.water_start_reading) * v.water_price + 
               (ur.electricity_end_reading - ur.electricity_start_reading) * v.electricity_price
          WHEN ur.water_start_reading IS NOT NULL AND ur.water_end_reading IS NOT NULL
          THEN (ur.water_end_reading - ur.water_start_reading) * v.water_price
          WHEN ur.electricity_start_reading IS NOT NULL AND ur.electricity_end_reading IS NOT NULL
          THEN (ur.electricity_end_reading - ur.electricity_start_reading) * v.electricity_price
          ELSE 0
        END
      `)).as('avg_cost')
      .groupBy('ur.who_pays');

    // By village statistics
    const byVillage = await db('utility_readings as ur')
      .join('apartments as a', 'ur.apartment_id', 'a.id')
      .join('villages as v', 'a.village_id', 'v.id')
      .select('v.name as village_name')
      .count('ur.id as reading_count')
      .avg(db.raw(`
        CASE 
          WHEN ur.water_start_reading IS NOT NULL AND ur.water_end_reading IS NOT NULL 
            AND ur.electricity_start_reading IS NOT NULL AND ur.electricity_end_reading IS NOT NULL
          THEN (ur.water_end_reading - ur.water_start_reading) * v.water_price + 
               (ur.electricity_end_reading - ur.electricity_start_reading) * v.electricity_price
          WHEN ur.water_start_reading IS NOT NULL AND ur.water_end_reading IS NOT NULL
          THEN (ur.water_end_reading - ur.water_start_reading) * v.water_price
          WHEN ur.electricity_start_reading IS NOT NULL AND ur.electricity_end_reading IS NOT NULL
          THEN (ur.electricity_end_reading - ur.electricity_start_reading) * v.electricity_price
          ELSE 0
        END
      `)).as('avg_cost')
      .groupBy('v.name')
      .orderBy('reading_count', 'desc');

    // Recent readings (last 30 days)
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    
    const [{ count: recentReadings }] = await db('utility_readings')
      .where('created_at', '>=', thirtyDaysAgo)
      .count('id as count');

    return {
      total_readings: parseInt(totalReadings as string),
      by_who_pays: byWhoPays.map(item => ({
        who_pays: String(item.who_pays),
        count: parseInt(item.count as string),
        avg_cost: parseFloat(item.avg_cost as string) || 0
      })),
      by_village: byVillage.map(item => ({
        village_name: String(item.village_name),
        reading_count: parseInt(item.reading_count as string),
        avg_cost: parseFloat(item.avg_cost as string) || 0
      })),
      recent_readings: parseInt(recentReadings as string)
    };
  }
}
