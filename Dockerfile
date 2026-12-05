FROM node:22-alpine

WORKDIR /app

COPY package*.json ./

RUN npm ci

COPY . .

EXPOSE 8080
EXPOSE 9229

CMD ["npm", "start"]
