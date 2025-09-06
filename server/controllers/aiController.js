import OpenAI from "openai";
import sql from "../configs/db.js";
import { clerkClient } from "@clerk/express";
import {v2 as cloudinary} from "cloudinary";
import axios from "axios";
import fs from 'fs';
import pdf from 'pdf-parse/lib/pdf-parse.js'

const AI = new OpenAI({
    apiKey: process.env.GEMINI_API_KEY,
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/"
});

export const generateArticle = async (req, res)=>{
    try {
        const {userId} = req.auth();
        const {prompt, length} = req.body;
        const plan = req.plan;
        const free_usage = req.free_usage;

        if(plan !== 'premium' && free_usage >= 10){
            return res.json({success: false, message: "Limit reached. Upgrade to premium"})
        }

    const response = await AI.chat.completions.create({
    model: "gemini-2.0-flash",
    messages: [
        {
            role: "user",
            content: prompt,
        },
    ],
    temperature: 0.7,
    max_tokens: length,
    }); 
    
    const content = response.choices[0].message.content

    await sql` INSERT INTO creations (user_id, prompt, content, type)
    VALUES (${userId}, ${prompt}, ${content}, 'article' )`;

    if(plan !== 'premium'){
        await clerkClient.users.updateUserMetadata(userId, {
            free_usage: free_usage + 1
        })
    }

    res.json({success: true, content})

    } catch (error) {
        console.log(error.message)
        res.json({success: false, message: error.message})
    }
}

export const generateBlogTitle = async (req, res)=>{
    try {
        const {userId} = req.auth();
        const {prompt} = req.body;
        const plan = req.plan;
        const free_usage = req.free_usage;

        if(plan !== 'premium' && free_usage >= 10){
            return res.json({success: false, message: "Limit reached. Upgrade to premium"})
        }

    const response = await AI.chat.completions.create({
    model: "gemini-2.0-flash",
    messages: [
        {
            role: "user",
            content: prompt,
        },
    ],
    temperature: 0.7,
    max_tokens: 100,
    }); 
    
    const content = response.choices[0].message.content

    await sql` INSERT INTO creations (user_id, prompt, content, type)
    VALUES (${userId}, ${prompt}, ${content}, 'blog-title' )`;

    if(plan !== 'premium'){
        await clerkClient.users.updateUserMetadata(userId, {
            privateMetadata:{
            free_usage: free_usage + 1
            }
        })
    }

    res.json({success: true, content})

    } catch (error) {
        console.log(error.message)
        res.json({success: false, message: error.message})
    }
}

export const generateImage = async (req, res)=>{
    try {
        const {userId} = req.auth();
        const {prompt, publish} = req.body;
        const plan = req.plan;
        //const free_usage = req.free_usage;

        if(plan !== 'premium' ){
            return res.json({success: false, message: "This feature is only available to premium subscriptions"})
        }

    if (!process.env.CLIPDROP_API_KEY) {
        return res.json({ success: false, message: "CLIPDROP_API_KEY is not set on the server" });
    }

    console.log("About to make request with:", {
        prompt: prompt?.substring(0, 50) + "...",
        apiKeyLength: process.env.CLIPDROP_API_KEY?.length,
        url: "https://clipdrop-api.co/text-to-image/v1"
    });

    let formData;
    try {
        formData = new FormData();
        formData.append('prompt', prompt);
        console.log("FormData created successfully");
    } catch (formError) {
        console.log("FormData creation failed:", formError);
        return res.json({ success: false, message: "Failed to create request data: " + formError.message });
    }

    console.log("About to make axios request...");
    let response;
    try {
        response = await axios.post("https://clipdrop-api.co/text-to-image/v1", formData, {
            headers: { 
                'x-api-key': process.env.CLIPDROP_API_KEY,
                'Content-Type': 'multipart/form-data'
            },
            responseType: "arraybuffer",
        });
        console.log("Axios request successful, response status:", response.status);
    } catch (axiosError) {
        console.log("Axios request failed:", axiosError);
        throw axiosError;
    }

    const { data } = response;

    const base64Image = `data:image/png;base64, ${Buffer.from(data, 'binary').toString('base64')}`;

    const {secure_url} = await cloudinary.uploader.upload(base64Image)

    await sql` INSERT INTO creations (user_id, prompt, content, type, publish)
    VALUES (${userId}, ${prompt}, ${secure_url}, 'image', ${publish ?? false} )`;

    

    res.json({success: true, content: secure_url})

    } catch (error) {
        console.log("generateImage full error:", {
            message: error.message,
            code: error.code,
            status: error.response?.status,
            statusText: error.response?.statusText,
            hasResponse: !!error.response,
            config: {
                url: error.config?.url,
                method: error.config?.method,
                headers: error.config?.headers
            }
        });

        const status = error.response?.status;
        let providerBody = error.response?.data;
        let parsedProvider;
        
        // Handle different error types
        if (error.code === 'ENOTFOUND' || error.code === 'ECONNREFUSED') {
            return res.json({ 
                success: false, 
                message: 'Network error: Unable to reach image generation service',
                code: 'NETWORK_ERROR'
            });
        }

        if (error.code === 'ECONNABORTED') {
            return res.json({ 
                success: false, 
                message: 'Request timeout: Image generation service took too long to respond',
                code: 'TIMEOUT_ERROR'
            });
        }

        try {
            if (providerBody && Buffer.isBuffer(providerBody)) {
                providerBody = providerBody.toString('utf8');
            }
            if (typeof providerBody === 'string') {
                parsedProvider = JSON.parse(providerBody);
            } else if (providerBody && typeof providerBody === 'object') {
                parsedProvider = providerBody;
            }
        } catch {}

        const providerMessageRaw = parsedProvider?.error || parsedProvider?.message || (typeof providerBody === 'string' ? providerBody : undefined) || error.message;

        // Normalize a friendly message and code for client handling
        let message = providerMessageRaw || 'Image generation failed';
        let code;
        if (status === 402 && typeof providerMessageRaw === 'string' && providerMessageRaw.toLowerCase().includes('not enough credits')) {
            code = 'PROVIDER_CREDITS_EXHAUSTED';
            message = 'Image generation is temporarily unavailable: provider credits are exhausted. Please try again later.';
        } else if (status === 401) {
            code = 'INVALID_API_KEY';
            message = 'Invalid API key for image generation service';
        } else if (status === 403) {
            code = 'ACCESS_FORBIDDEN';
            message = 'Access forbidden: Check your API key permissions';
        } else if (!status) {
            code = 'REQUEST_FAILED';
            message = 'Request failed: ' + error.message;
        }

        console.log("generateImage error", { status, providerMessage: providerMessageRaw, code });
        res.json({ success: false, message, code, details: parsedProvider })
    }
}

export const removeImageBackground = async (req, res)=>{
    try {
        const {userId} = req.auth();
        const {image} = req.file;
        const plan = req.plan;
        //const free_usage = req.free_usage;

        if(plan !== 'premium' ){
            return res.json({success: false, message: "Limit reached. Upgrade to premium"})
        }

    const secure_url = await cloudinary.uploader.upload(image.path,{
    transformation:[
        {
            effect: 'background_removal',
            background_removal: 'remove_the_background'
        }
    ]
}); 
    await sql` INSERT INTO creations (user_id, prompt, content, type)
    VALUES (${userId}, 'Remove background from image', ${secure_url}, 'image' )`;

    res.json({success: true, content: secure_url})

    } catch (error) {
        console.log(error.message)
        res.json({success: false, message: error.message})
    }
}

export const removeImageObject = async (req, res)=>{
    try {
        const {userId} = req.auth();
        const {object} = req.file;
        const plan = req.plan;
        //const free_usage = req.free_usage;

        if(plan !== 'premium' ){
            return res.json({success: false, message: "Limit reached. Upgrade to premium"})
        }

    const {public_id} = await cloudinary.uploader.upload(image.path);

    const imageUrl = cloudinary.url(public_id,{
        transformation: [{effect: `gen_remove:${object}`}],
        resource_type: 'image'
    })

    await sql` INSERT INTO creations (user_id, prompt, content, type)
    VALUES (${userId}, ${`Remove ${object} from image `}, ${imageUrl}, 'image' )`;

    res.json({success: true, content: imageUrl})

    } catch (error) {
        console.log(error.message)
        res.json({success: false, message: error.message})
    }
}

export const resumeReview = async (req, res)=>{
    try {
        const {userId} = req.auth();
        const {resume} = req.file;
        const plan = req.plan;
        //const free_usage = req.free_usage;

        if(plan !== 'premium' ){
            return res.json({success: false, message: "Limit reached. Upgrade to premium"})
        }

    if(resume.size() > 5 * 1024 * 1024){
        return res.json({success: false, message: "Resume file size exceeds allowed size (5MB)."})
    } 

    const dataBuffer = fs.readFileSync(resume.path)
    const pdfData = await pdf(dataBuffer)

    const prompt = `Revieew the following resume and provide constructive feedback on its strengths, weeknesses, and areas from improvement. Resume content: \n ${pdfData.text} `

    const response = await AI.chat.completions.create({
    model: "gemini-2.0-flash",
    messages: [
        {
            role: "user",
            content: prompt,
        },
    ],
    temperature: 0.7,
    max_tokens: 1000,
    }); 
    
    const content = response.choices[0].message.content

    await sql` INSERT INTO creations (user_id, prompt, content, type)
    VALUES (${userId}, ,Review the uploaded resume' , ${content}, 'resume-review' )`;

    res.json({success: true, content})

    } catch (error) {
        console.log(error.message)
        res.json({success: false, message: error.message})
    }
}