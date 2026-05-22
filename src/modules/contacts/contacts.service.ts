import { Injectable, Logger, OnModuleInit, HttpException, HttpStatus } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { CreateContactDto, UpdateContactDto } from './dto/create-contact.dto';

@Injectable()
export class ContactsService implements OnModuleInit {
  private readonly logger = new Logger(ContactsService.name);

  // Hardcoded for Phase 1 as requested
  private readonly DEFAULT_ORG_ID = '00000000-0000-0000-0000-000000000001';
  private readonly DEFAULT_OWNER_ID = '00000000-0000-0000-0000-000000000002';

  constructor(private readonly db: DatabaseService) {}

  async onModuleInit() {
    this.logger.log('ContactsModule initializing: Provisioning public.contacts schema...');
    try {
      await this.db.query(`CREATE SCHEMA IF NOT EXISTS public;`);
      
      await this.db.query(`
        CREATE TABLE IF NOT EXISTS public.contacts (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            organization_id UUID NOT NULL,
            owner_id UUID NOT NULL,
            first_name VARCHAR(100),
            last_name VARCHAR(100),
            email VARCHAR(255) NOT NULL,
            phone VARCHAR(50),
            company VARCHAR(255),
            contact_type VARCHAR(50) CHECK (contact_type IN ('vendor', 'client', 'candidate')),
            visibility VARCHAR(20) DEFAULT 'private' CHECK (visibility IN ('private', 'team', 'public')),
            tags TEXT[],
            notes TEXT,
            created_at TIMESTAMP DEFAULT NOW(),
            updated_at TIMESTAMP DEFAULT NOW()
        );
      `);

      // Add indexes, ignoring if they already exist
      await this.db.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_org_email ON public.contacts(organization_id, email);`);
      await this.db.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_org_phone ON public.contacts(organization_id, phone);`);

      this.logger.log('public.contacts tables and indexes initialized successfully.');
    } catch (err) {
      this.logger.error(`Failed to provision Contacts tables: ${err.message}`, err.stack);
    }
  }

  async getContacts(page = 1, limit = 50, search?: string) {
    const offset = (page - 1) * limit;
    let query = `
      SELECT id, first_name, last_name, email, phone, company, contact_type, visibility, tags, notes, created_at
      FROM public.contacts
      WHERE organization_id = $1
    `;
    const params: any[] = [this.DEFAULT_ORG_ID];

    if (search) {
      query += ` AND (email ILIKE $2 OR first_name ILIKE $2 OR last_name ILIKE $2 OR company ILIKE $2)`;
      params.push(`%${search}%`);
    }

    query += ` ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    params.push(limit, offset);

    const res = await this.db.query(query, params);
    
    // Get total count
    let countQuery = `SELECT COUNT(*) FROM public.contacts WHERE organization_id = $1`;
    const countParams: any[] = [this.DEFAULT_ORG_ID];
    if (search) {
      countQuery += ` AND (email ILIKE $2 OR first_name ILIKE $2 OR last_name ILIKE $2 OR company ILIKE $2)`;
      countParams.push(`%${search}%`);
    }
    const countRes = await this.db.query(countQuery, countParams);

    return {
      data: res.rows,
      meta: {
        total: parseInt(countRes.rows[0].count, 10),
        page,
        limit,
      }
    };
  }

  async createContact(dto: CreateContactDto) {
    try {
      const res = await this.db.query(
        `INSERT INTO public.contacts 
         (organization_id, owner_id, first_name, last_name, email, phone, company, contact_type, visibility, tags, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING *`,
        [
          this.DEFAULT_ORG_ID,
          this.DEFAULT_OWNER_ID,
          dto.firstName || null,
          dto.lastName || null,
          dto.email,
          dto.phone || null,
          dto.company || null,
          dto.contactType || 'client',
          dto.visibility || 'private',
          dto.tags || [],
          dto.notes || null,
        ]
      );
      return res.rows[0];
    } catch (err: any) {
      if (err.code === '23505') { // Unique violation
        throw new HttpException('A contact with this email or phone already exists.', HttpStatus.CONFLICT);
      }
      throw new HttpException(err.message, HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async deleteContact(id: string) {
    const res = await this.db.query(
      `DELETE FROM public.contacts WHERE id = $1 AND organization_id = $2 RETURNING id`,
      [id, this.DEFAULT_ORG_ID]
    );
    if (res.rows.length === 0) {
      throw new HttpException('Contact not found', HttpStatus.NOT_FOUND);
    }
    return { success: true, message: 'Contact deleted successfully.' };
  }
}
