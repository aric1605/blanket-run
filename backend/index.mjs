
export const handler = async (event) => {
  const response = {
    message: "Blanket Run backend is running!",
    status: "healthy",
  };

  return {
    statusCode: 200,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
    body: JSON.stringify(response),
  };
};
