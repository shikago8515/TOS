FROM maven:3.9.11-eclipse-temurin-21 AS build
WORKDIR /workspace
COPY pom.xml ./
RUN mvn -B -DskipTests dependency:go-offline
COPY src ./src
RUN mvn -B -DskipTests package

FROM eclipse-temurin:21-jre-alpine
RUN apk add --no-cache wget \
    && addgroup -S tos \
    && adduser -S -G tos tos
WORKDIR /app
COPY --from=build /workspace/target/tms-identity-service-*.jar /app/app.jar
ENV TOS_IDENTITY_BIND_ADDRESS=0.0.0.0
USER tos
EXPOSE 8080
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75.0", "-Duser.timezone=UTC", "-jar", "/app/app.jar"]
