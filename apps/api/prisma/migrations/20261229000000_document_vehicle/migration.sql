-- DOC-4: документы на машину и её фото относятся к одной машине
ALTER TABLE "DriverDocument" ADD COLUMN "vehicleId" UUID;
ALTER TABLE "DriverDocument" ADD CONSTRAINT "DriverDocument_vehicleId_fkey"
  FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

UPDATE "DriverDocument" d SET "vehicleId" = v.id
  FROM "Vehicle" v
 WHERE v."driverId" = d."driverId" AND v."isActive" AND d.type IN ('vehicle_docs', 'vehicle_photo');

-- у водителя одна действующая машина
CREATE UNIQUE INDEX "Vehicle_one_active" ON "Vehicle"("driverId") WHERE "isActive";
