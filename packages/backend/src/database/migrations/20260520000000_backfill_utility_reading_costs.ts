import { Knex } from 'knex';

const MAX_METER_VALUE = 999999;

/**
 * Backfill water_cost and electricity_cost for existing utility_readings rows
 * that were created before cost snapshotting was implemented.
 *
 * Uses the village rates current at the time of this migration as the best
 * available approximation for the historical cost.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    UPDATE utility_readings ur
    SET
      water_cost = CASE
        WHEN ur.water_start_reading IS NOT NULL AND ur.water_end_reading IS NOT NULL
        THEN (
          CASE
            WHEN ur.water_end_reading >= ur.water_start_reading
            THEN ur.water_end_reading - ur.water_start_reading
            ELSE (${MAX_METER_VALUE} - ur.water_start_reading) + ur.water_end_reading
          END
        ) * COALESCE(v.water_price, 0)
        ELSE 0
      END,
      electricity_cost = CASE
        WHEN ur.electricity_start_reading IS NOT NULL AND ur.electricity_end_reading IS NOT NULL
        THEN (
          CASE
            WHEN ur.electricity_end_reading >= ur.electricity_start_reading
            THEN ur.electricity_end_reading - ur.electricity_start_reading
            ELSE (${MAX_METER_VALUE} - ur.electricity_start_reading) + ur.electricity_end_reading
          END
        ) * COALESCE(v.electricity_price, 0)
        ELSE 0
      END
    FROM apartments a
    JOIN villages v ON a.village_id = v.id
    WHERE ur.apartment_id = a.id
      AND (ur.water_cost IS NULL OR ur.electricity_cost IS NULL)
  `);
}

export async function down(_knex: Knex): Promise<void> {
  // Intentionally left empty: clearing the backfilled values would restore
  // the broken state where costs were always recalculated from live rates.
}
