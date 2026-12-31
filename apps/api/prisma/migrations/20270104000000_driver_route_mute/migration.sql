-- CreateTable
CREATE TABLE "DriverRouteMute" (
    "driverId" UUID NOT NULL,
    "routeId" UUID NOT NULL,

    CONSTRAINT "DriverRouteMute_pkey" PRIMARY KEY ("driverId","routeId")
);

-- AddForeignKey
ALTER TABLE "DriverRouteMute" ADD CONSTRAINT "DriverRouteMute_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverRouteMute" ADD CONSTRAINT "DriverRouteMute_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "Route"("id") ON DELETE CASCADE ON UPDATE CASCADE;
